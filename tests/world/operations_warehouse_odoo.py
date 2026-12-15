"""Odoo adapter contract with deterministic record doubles, no ERP required."""
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace as Row
import sys
import unittest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'integrations/odoo/brainsnn_warehouse'))
from snapshot import read_snapshot


class Records(list):
    def search(self, domain, **kwargs):
        assert ('company_id', '=', 9) in domain
        assert not kwargs or kwargs.get('order') == 'id'
        return self


class Env(dict):
    cr = Row(dbname='example')
    company = Row(id=9)


class Adapter(unittest.TestCase):
    def setUp(self):
        self.now = datetime(2026, 12, 15, tzinfo=timezone.utc)
        self.config = dict(database='example', company_id=9, warehouse_id=4,
                           site='Site', revision='v9', start='in', finish='out',
                           nodes=[dict(id='in', x=1, z=0), dict(id='out', x=1, z=8)],
                           edges=[dict(id='front', a='in', b='out')],
                           bins=[dict(id='A', locationId=77, zone='A', side='left',
                                      node='in', group='case', capacity=10, qty=999)])
        loc = Row(id=77, barcode='bin-100')
        product = Row(id=4, default_code='K01', name='Filter', barcode='code-1', tracking='none')
        quant = Row(location_id=loc, product_id=product, quantity=12, reserved_quantity=3, owner_id=False)
        line = Row(location_id=loc, product_id=product, quantity_product_uom=1, picked=False, picking_id=Row(id=42))
        self.env = Env({'stock.location': Records([loc]), 'stock.quant': Records([quant]),
                        'stock.move.line': Records([line, line]),
                        'stock.picking': Records([Row(name='WH/OUT/5', move_line_ids=[line, line])])})

    def read(self, telemetry=None):
        return read_snapshot(self.env, self.config, telemetry, self.now)

    def test_quant_and_transfer_contract(self):
        result = self.read()
        b = result['bins'][0]
        self.assertEqual([b[k] for k in ('locationCode', 'sku', 'qty', 'reserved', 'moves')],
                         ['bin-100', 'K01', 12, 3, 1])
        self.assertEqual(result['orders'][0]['lines'], [dict(bin='A', sku='K01', qty=2)])
        self.assertEqual(result['equipment'], [])
        self.assertNotIn('database', result)

    def test_fleet_freshness(self):
        telemetry = dict(warehouse_id=4, revision='v9', as_of=self.now.isoformat(),
                         equipment=[dict(id='FL', node='out', status='busy')])
        self.assertEqual(self.read(telemetry)['equipment'], telemetry['equipment'])
        for when in (-61, 30):
            telemetry['as_of'] = (self.now + timedelta(seconds=when)).isoformat()
            self.assertEqual(self.read(telemetry)['equipment'], [])
        telemetry.update(revision='v8', as_of=self.now.isoformat())
        self.assertEqual(self.read(telemetry)['equipment'], [])

    def test_scope(self):
        for field in ('database', 'company_id'):
            with self.subTest(field=field):
                with self.assertRaises(ValueError):
                    read_snapshot(self.env, {**self.config, field: 'other'})
        self.env['stock.location'].clear()
        with self.assertRaises(ValueError):
            self.read()

    def test_incomplete_transfer_is_not_shortened(self):
        self.env['stock.picking'][0].move_line_ids.append(Row(location_id=Row(id=111),
            product_id=Row(id=123), quantity_product_uom=1, picked=False))
        with self.assertRaisesRegex(ValueError, 'partial'):
            self.read()

    def test_stock_constraints(self):
        q = self.env['stock.quant'][0]
        q.quantity = 3.5
        with self.assertRaises(ValueError):
            self.read()
        q.quantity = 12
        q.reserved_quantity = 1
        with self.assertRaisesRegex(ValueError, 'reservations'):
            self.read()
        q.reserved_quantity = 3
        q.product_id.tracking = 'serial'
        with self.assertRaises(ValueError):
            self.read()
        q.product_id.tracking = 'none'
        self.env['stock.quant'].append(Row(product_id=Row(id=6), quantity=1, location_id=q.location_id))
        with self.assertRaisesRegex(ValueError, 'Mixed'):
            self.read()


if __name__ == '__main__':
    unittest.main()
