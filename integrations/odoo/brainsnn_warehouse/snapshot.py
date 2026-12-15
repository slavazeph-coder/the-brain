"""Build an inventory view from one transaction. No Odoo imports for fixture tests."""
from collections import defaultdict
from datetime import datetime, timedelta, timezone


def units(value):
    if not isinstance(value, (int, float)) or not 0 <= value <= 1_000_000 or int(value) != value:
        raise ValueError('Expected non-negative, whole product units.')
    return int(value)


def positive_id(value):
    return type(value) is int and value > 0


def code(value):
    return (isinstance(value, str) and value == value.strip() and 0 < len(value) <= 96
            and not any(ord(char) < 32 or ord(char) == 127 for char in value))


def vehicles(config, observations, now):
    # Fleet status is optional. A malformed feed must not turn valid inventory
    # into an unusable picking view, or supply an unchecked vehicle position.
    if not isinstance(observations, dict) or not positive_id(observations.get('warehouse_id')):
        return []
    if observations['warehouse_id'] != config['warehouse_id']:
        return []
    if observations.get('revision') != config['revision']:
        return []
    try:
        stamp = datetime.fromisoformat(observations.get('as_of'))
        if stamp.tzinfo is None or not 0 <= (now - stamp).total_seconds() <= 60:
            return []
    except (TypeError, ValueError, OverflowError):
        return []
    equipment = observations.get('equipment')
    if not isinstance(equipment, list) or len(equipment) > 80:
        return []
    nodes = {node['id'] for node in config['nodes']}
    seen, result = set(), []
    for row in equipment:
        if (not isinstance(row, dict) or not code(row.get('id')) or row['id'] in seen
                or not code(row.get('node')) or row['node'] not in nodes
                or row.get('status') not in ('busy', 'idle', 'down', 'unknown')):
            return []
        seen.add(row['id'])
        result.append({key: row[key] for key in ('id', 'node', 'status')})
    return result


def read_snapshot(env, config, observations=None, now=None):
    now = now or datetime.now(timezone.utc)
    if (not isinstance(config, dict) or not positive_id(config.get('company_id'))
            or not positive_id(config.get('warehouse_id'))):
        raise ValueError('Company and warehouse IDs must be positive integers.')
    if env.cr.dbname != config['database'] or env.company.id != config['company_id']:
        raise ValueError('Database or active company does not match the site mapping.')
    company = env.company.id
    warehouse = config['warehouse_id']
    scope = [('company_id', '=', company)]
    bins = config['bins']
    ids = [b['locationId'] for b in bins]
    if not 1 <= len(bins) <= 320 or len(set(ids)) != len(ids) or not all(type(i) is int and i > 0 for i in ids):
        raise ValueError('Each bin needs one distinct internal location ID.')
    locations = env['stock.location'].search(scope + [
        ('id', 'in', ids), ('warehouse_id', '=', warehouse), ('usage', '=', 'internal')])
    by_id = {loc.id: loc for loc in locations}
    if set(by_id) != set(ids) or any(not loc.barcode for loc in locations):
        raise ValueError('A mapped location is missing, inaccessible, outside the warehouse or has no barcode.')

    def rows(model, domain, maximum):
        records = env[model].search(scope + domain, order='id', limit=maximum + 1)
        if len(records) > maximum:
            raise ValueError('Result too large. Review the warehouse scope.')
        return records

    bins_by_location = {}
    for b in bins:
        loc = by_id[b['locationId']]
        row = {k: b[k] for k in ('id', 'node', 'zone', 'side', 'capacity', 'group')}
        row.update(locationCode=loc.barcode, qty=0, reserved=0, moves=0, sku='', barcode='', label='Empty')
        bins_by_location[loc.id] = row
    product_ids = {}
    for q in rows('stock.quant', [('location_id', 'in', ids)], 10000):
        key, product = q.location_id.id, q.product_id
        if not q.quantity and not q.reserved_quantity:
            continue
        if product_ids.setdefault(key, product.id) != product.id:
            raise ValueError('Mixed SKU bin. Split locations before route review.')
        if product.tracking != 'none' or not product.barcode or not product.default_code or q.owner_id:
            raise ValueError('Requires untracked, company-owned products with a SKU and barcode.')
        row = bins_by_location[key]
        row['qty'] += units(q.quantity)
        row['reserved'] += units(q.reserved_quantity)
        row.update(sku=product.default_code, barcode=product.barcode, label=product.name)
    if any(row['reserved'] > row['qty'] for row in bins_by_location.values()):
        raise ValueError('Reservations exceed on-hand inventory.')

    visits = defaultdict(set)
    since = (now - timedelta(days=30)).astimezone(timezone.utc).replace(tzinfo=None)
    for ml in rows('stock.move.line', [
        ('location_id', 'in', ids), ('state', '=', 'done'), ('date', '>=', since),
        ('picking_type_id.code', '=', 'outgoing'), ('quantity_product_uom', '>', 0),
    ], 50000):
        if ml.picking_id and product_ids.get(ml.location_id.id) == ml.product_id.id:
            visits[ml.location_id.id].add(ml.picking_id.id)
    for key, seen in visits.items():
        bins_by_location[key]['moves'] = len(seen)

    orders = []
    allocated = defaultdict(int)
    for picking in rows('stock.picking', [
        ('picking_type_id.warehouse_id', '=', warehouse),
        ('picking_type_id.code', '=', 'outgoing'), ('state', '=', 'assigned'),
    ], 200):
        lines = {}
        for ml in picking.move_line_ids:
            key = ml.location_id.id
            if ml.picked or not ml.quantity_product_uom or product_ids.get(key) != ml.product_id.id:
                raise ValueError('Partly picked, empty, unmapped or unmatched transfer. No partial route.')
            row = bins_by_location[key]
            line = lines.setdefault(key, dict(bin=row['id'], sku=row['sku'], qty=0))
            qty = units(ml.quantity_product_uom)
            line['qty'] += qty
            allocated[key] += qty
            if allocated[key] > row['reserved']:
                raise ValueError('Assigned quantities exceed the visible reservations.')
        if not 1 <= len(lines) <= 12:
            raise ValueError('Supported order size is one to twelve locations.')
        orders.append({'id': picking.name, 'lines': list(lines.values())})
    result = {k: config[k] for k in ('site', 'revision', 'nodes', 'edges', 'start', 'finish')}
    result.update(schema='brainsnn.warehouse/v1', bins=list(bins_by_location.values()),
                  equipment=vehicles(config, observations, now), orders=orders)
    return result
