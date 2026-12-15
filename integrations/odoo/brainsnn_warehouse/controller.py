"""Private, read-only warehouse viewer. The browser never receives credentials."""
import json
import os
from pathlib import Path

from odoo import http
from odoo.http import request
from werkzeug.exceptions import Forbidden, ServiceUnavailable

from .snapshot import read_snapshot


def require_inventory_user():
    if not request.env.user.has_group('stock.group_stock_user'):
        raise Forbidden()


def read_json(path):
    with open(path, 'rb') as source:
        raw = source.read(2 * 1024 * 1024 + 1)
    if len(raw) > 2 * 1024 * 1024:
        raise ValueError('Configuration exceeds 2 MiB.')
    return json.loads(raw)


HEADERS = [('Cache-Control', 'no-store, private'), ('X-Content-Type-Options', 'nosniff'),
           ('Referrer-Policy', 'no-referrer'), ('X-Frame-Options', 'SAMEORIGIN')]


class WarehouseReview(http.Controller):
    @http.route('/brainsnn/warehouse', type='http', auth='user', methods=['GET'])
    def viewer(self):
        require_inventory_user()
        path = Path(__file__).with_name('viewer.html')
        if not path.is_file():
            raise ServiceUnavailable()
        return request.make_response(path.read_bytes(), headers=HEADERS + [
            ('Content-Type', 'text/html; charset=utf-8'),
            ('Content-Security-Policy', "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; "
             "connect-src 'self'; img-src data: blob:; frame-ancestors 'self'; base-uri 'none'; form-action 'none'")])

    @http.route('/brainsnn/warehouse/snapshot', type='http', auth='user', methods=['GET'])
    def snapshot(self):
        require_inventory_user()
        try:
            config = read_json(os.environ['BRAINSNN_WAREHOUSE_LAYOUT'])
            feed = os.environ.get('BRAINSNN_WAREHOUSE_EQUIPMENT')
            telemetry = read_json(feed) if feed else None
            payload = read_snapshot(request.env, config, telemetry)
        except (KeyError, TypeError, ValueError, OSError):
            return request.make_json_response({'error': 'Review warehouse setup and inventory.'},
                                              headers=HEADERS, status=422)
        return request.make_json_response(payload, headers=HEADERS)
