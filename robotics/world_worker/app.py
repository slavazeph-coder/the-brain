"""Private World Studio worker. Run behind TLS, with one Uvicorn process.

No user-supplied commands or remote input URLs are accepted. GPU adapters are
operator-installed, license-reviewed executables and remain disabled by default.
"""
from __future__ import annotations
import asyncio
import base64
from contextlib import asynccontextmanager
import hashlib
import hmac
import json
import logging
import math
import os
from pathlib import Path
import re
import secrets
import shutil
import signal
import sqlite3
import stat
import time
from typing import Literal

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel, ConfigDict, Field
from .geometry import ARENA_CLOUD_MAX_BYTES, MAX_PREVIEW_COORDINATE, load_arena_cloud
from .auth import Identities, OPERATOR_OWNER

MIB = 1024 ** 2
FILE_BYTES = 200 * MIB  # a photo or a point-cloud hand-off
VIDEO_BYTES = 2 * 1024 ** 3  # five minutes of 4K30 HEVC is about 1 GB; H.264 or 1080p60 can approach 2
UPLOADS_BYTES = 6 * 1024 ** 3  # all owners' unfinished and kept uploads together
ID = re.compile(r"^[a-f0-9]{32}$")
SAFE_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,100}$")
IDEMPOTENCY_KEY = re.compile(r'^[A-Za-z0-9][A-Za-z0-9_.:-]{15,127}$')
IDEMPOTENCY_SECONDS = 7 * 86400
MAX_ARTIFACTS = 40  # one job's published files; worker-client.mjs and scene_usd.ARTIFACT_LIMIT carry the same bound
# An adapter secret is an environment variable name; the worker's own token and tenants never pass to adapters.
SECRET_NAME = re.compile(r"^(?!WORLD_WORKER_|WORLD_TENANTS)[A-Z][A-Z0-9_]{0,63}$")
ACTIVE = ('prepared', 'queued', 'running')
UPLOAD_SUFFIXES = {'image': ['.jpg', '.jpeg', '.png', '.webp'], 'video': ['.mp4', '.mov', '.webm'],
                   'cloud': ['.json'], 'capture': ['.json'], 'replay': ['.json'], 'ifc': ['.ifc'], 'asbuilt': ['.json'],
                   'splat': ['.ply'], 'repair': ['.json'], 'survey': ['.ply'], 'localization': ['.json'],
                   'motion': ['.bvh'], 'retarget': ['.json'], 'biomech-model': ['.osim'],
                   'biomech-motion': ['.mot', '.sto'], 'biomech-options': ['.json'], 'biomech-loads': ['.json'],
                   'site-camera-options': ['.json']}
# These layers are private engine grants, never an implicit expansion of a
# visitor's existing image/video or inspect access. Limits match each parser.
LAYER_UPLOADS = {'splat': ('splat-repair', 64 * MIB), 'repair': ('splat-repair', 256 * 1024),
                 'survey': ('localization-map', 64 * MIB), 'localization': ('localization-map', 16 * MIB),
                 'motion': ('motion-retarget', 8 * MIB), 'retarget': ('motion-retarget', 16 * 1024),
                 'biomech-model': ('biomechanics', 8 * MIB), 'biomech-motion': ('biomechanics', 8 * MIB),
                 'biomech-options': ('biomechanics', 32 * 1024), 'biomech-loads': ('biomechanics', 8 * MIB),
                 'site-camera-options': ('site-camera-detection', 8192)}
NUMERICAL_ENV = ('OMP_NUM_THREADS', 'OPENBLAS_NUM_THREADS', 'MKL_NUM_THREADS')
SOMA_ENV = ('WORLD_SOMA_RUNTIME_DIR', 'WORLD_SOMA_DEVICE', 'WARP_CACHE_PATH')

class UploadBody(BaseModel):
    model_config = ConfigDict(extra='forbid')
    name: str = Field(min_length=1, max_length=160)
    kind: Literal['image', 'video', 'cloud', 'capture', 'replay', 'ifc', 'asbuilt',
                  'splat', 'repair', 'survey', 'localization', 'motion', 'retarget',
                  'biomech-model', 'biomech-motion', 'biomech-options', 'biomech-loads', 'site-camera-options']
    size: int = Field(gt=0, le=VIDEO_BYTES, strict=True)

class JobBody(BaseModel):
    model_config = ConfigDict(extra='forbid')
    engine: str = Field(min_length=1, max_length=64)
    upload_ids: list[str] = Field(min_length=1, max_length=12)
    consent: bool = Field(strict=True)
    # A finished job of the same owner whose files this one may read (the scene compiler's naming step reads the
    # reconstruction's frames and camera poses). Only engines configured with "source_job": true accept one.
    source_job: str | None = Field(default=None, min_length=32, max_length=32)

class TicketBody(BaseModel):
    model_config = ConfigDict(extra='forbid')
    artifact: int = Field(ge=0, le=MAX_ARTIFACTS - 1, strict=True)


def idempotency_request(request, body):
    keys = request.headers.getlist('idempotency-key')
    if not keys:
        return None, ''
    if len(keys) != 1 or not IDEMPOTENCY_KEY.fullmatch(keys[0]):
        raise HTTPException(422, 'Use one Idempotency-Key containing 16–128 safe ASCII characters.')
    encoded = json.dumps(body, sort_keys=True, separators=(',', ':'), allow_nan=False).encode()
    return keys[0], hashlib.sha256(encoded).hexdigest()


class Store:
    def __init__(self, root: Path):
        self.root = root.resolve()
        self.root.mkdir(mode=0o700, parents=True, exist_ok=True)
        (root / 'uploads').mkdir(exist_ok=True)
        (root / 'jobs').mkdir(exist_ok=True)
        self.db = sqlite3.connect(root / 'state.sqlite', check_same_thread=False)
        self.db.row_factory = sqlite3.Row
        self.db.executescript('''PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS uploads (id TEXT PRIMARY KEY, name TEXT, kind TEXT, size INTEGER, offset INTEGER, created REAL);
        CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, engine TEXT, status TEXT, uploads TEXT, created REAL, error TEXT, artifacts TEXT);
        CREATE TABLE IF NOT EXISTS idempotency (
          owner_id TEXT NOT NULL, request_key TEXT NOT NULL, path TEXT NOT NULL,
          body_hash TEXT NOT NULL, resource_kind TEXT NOT NULL, resource_id TEXT NOT NULL,
          created REAL NOT NULL, PRIMARY KEY (owner_id, request_key));
        ''')
        # Existing private data belongs only to the reserved operator identity.
        # Never infer its owner from whichever tenant happens to connect first.
        for table in ['uploads', 'jobs']:
            if 'owner_id' not in {row['name'] for row in self.db.execute(f'PRAGMA table_info({table})')}:
                self.db.execute(f"ALTER TABLE {table} ADD COLUMN owner_id TEXT NOT NULL DEFAULT '{OPERATOR_OWNER}'")
            self.db.execute(f'CREATE INDEX IF NOT EXISTS {table}_owner ON {table}(owner_id, created)')
        if 'source_job' not in {row['name'] for row in self.db.execute('PRAGMA table_info(jobs)')}:
            self.db.execute('ALTER TABLE jobs ADD COLUMN source_job TEXT')
        self.db.execute("UPDATE jobs SET status='failed', error='Worker restarted; execution was interrupted.' WHERE status IN ('queued','running')")
        self.db.commit()

    def upload(self, uid, owner_id=None):
        if not ID.fullmatch(uid):
            raise HTTPException(404, 'Upload not found.')
        row = self.db.execute('SELECT * FROM uploads WHERE id=?' + (' AND owner_id=?' if owner_id is not None else ''),
                              (uid, owner_id) if owner_id is not None else (uid,)).fetchone()
        if not row:
            raise HTTPException(404, 'Upload not found.')
        return dict(row)

    def job(self, jid, owner_id=None):
        if not ID.fullmatch(jid):
            raise HTTPException(404, 'Job not found.')
        row = self.db.execute('SELECT * FROM jobs WHERE id=?' + (' AND owner_id=?' if owner_id is not None else ''),
                              (jid, owner_id) if owner_id is not None else (jid,)).fetchone()
        if not row:
            raise HTTPException(404, 'Job not found.')
        value = dict(row)
        value['upload_ids'] = json.loads(value.pop('uploads'))
        value['artifacts'] = json.loads(value['artifacts'] or '[]')
        return value

    def state(self, jid, state, error=None, artifacts=None):
        self.db.execute('UPDATE jobs SET status=?, error=?, artifacts=? WHERE id=?',
                        (state, error, json.dumps(artifacts or []), jid))
        self.db.commit()

    def upload_path(self, uid, owner_id=None):
        self.upload(uid, owner_id)
        return self.root / 'uploads' / uid

    def in_use(self, uid, running_ids=()):
        return any(uid in json.loads(row['uploads']) for row in self.db.execute('SELECT id,status,uploads FROM jobs')
                   if row['status'] in ACTIVE or row['id'] in running_ids)

    def prune(self, ttl, running_ids=()):
        cutoff = time.time() - ttl
        self.db.execute('DELETE FROM idempotency WHERE created<?', (time.time() - IDEMPOTENCY_SECONDS,))
        for row in list(self.db.execute("SELECT id FROM jobs WHERE created<? AND status NOT IN ('queued','running')", (cutoff,))):
            if row['id'] in running_ids: continue
            shutil.rmtree(self.root / 'jobs' / row['id'], ignore_errors=True)
            self.db.execute('DELETE FROM jobs WHERE id=?', (row['id'],))
        for row in list(self.db.execute('SELECT id FROM uploads WHERE created<?', (cutoff,))):
            if not self.in_use(row['id'], running_ids):
                (self.root / 'uploads' / row['id']).unlink(missing_ok=True)
                self.db.execute('DELETE FROM uploads WHERE id=?', (row['id'],))
        self.db.commit()

    def replay(self, owner, key, path, body_hash):
        """Run under io_lock, after authentication and current engine admission.

        Store identifiers, not response snapshots: retries report the current
        resource state and never resurrect cancelled, deleted or expired work.
        """
        if key is None:
            return None
        row = self.db.execute('SELECT * FROM idempotency WHERE owner_id=? AND request_key=?', (owner, key)).fetchone()
        if row:
            if row['path'] != path or row['body_hash'] != body_hash:
                raise HTTPException(409, 'Idempotency-Key was already used for a different request.')
            try:
                resource = self.upload(row['resource_id'], owner) if row['resource_kind'] == 'upload' else self.job(row['resource_id'], owner)
            except HTTPException:
                raise HTTPException(410, 'The original resource expired or was deleted; this key cannot recreate it.') from None
            return JSONResponse(resource, status_code=201 if path in ('/v1/uploads', '/v1/jobs') else 200,
                                headers={'Idempotency-Replayed': 'true'})
        if (self.db.execute('SELECT COUNT(*) FROM idempotency').fetchone()[0] >= 10000 or
                self.db.execute('SELECT COUNT(*) FROM idempotency WHERE owner_id=?', (owner,)).fetchone()[0] >= 2000):
            raise HTTPException(429, 'Idempotency record budget reached. Wait for the seven-day retry window to expire.')
        return None

    def remember(self, owner, key, path, body_hash, kind, resource_id):
        # Called in the SAME SQLite transaction as the resource mutation.
        if key is not None:
            self.db.execute('INSERT INTO idempotency VALUES (?,?,?,?,?,?,?)',
                            (owner, key, path, body_hash, kind, resource_id, time.time()))
    def storage_commitment(self, job_limit, running_ids=(), owner_id=None):
        """Charge existing bytes plus unwritten upload/job reservations once.

        Database state persists reservations across HTTP requests and restarts.
        A cancelled adapter keeps its reservation until its process has stopped.
        Caller serializes admission and upload mutations with the worker IO lock.
        """
        condition, arguments = (' WHERE owner_id=?', (owner_id,)) if owner_id is not None else ('', ())
        uploads = list(self.db.execute('SELECT id,size FROM uploads' + condition, arguments))
        jobs = list(self.db.execute('SELECT id,status FROM jobs' + condition, arguments))
        upload_ids, job_ids = {row['id'] for row in uploads}, {row['id'] for row in jobs}
        used, upload_bytes, job_bytes = 0, {}, {}
        for path in self.root.rglob('*'):
            parts = path.relative_to(self.root).parts
            if owner_id is not None and not (len(parts) >= 2 and (
                    (parts[0] == 'uploads' and parts[1] in upload_ids) or (parts[0] == 'jobs' and parts[1] in job_ids))):
                continue
            try:
                if path.is_symlink() or not path.is_file():
                    continue
                size = path.stat().st_size
            except FileNotFoundError:
                continue  # Adapter may rename a temporary file while monitored.
            used += size
            if len(parts) == 2 and parts[0] == 'uploads':
                upload_bytes[parts[1]] = size
            elif len(parts) >= 3 and parts[0] == 'jobs':
                job_bytes[parts[1]] = job_bytes.get(parts[1], 0) + size
        upload_remaining = sum(max(0, row['size'] - upload_bytes.get(row['id'], 0))
                               for row in uploads)
        active_ids = {row['id'] for row in jobs if row['status'] in ACTIVE}
        active_ids.update(set(running_ids) & job_ids)
        job_remaining = sum(max(0, job_limit - job_bytes.get(jid, 0)) for jid in active_ids)
        # Leave room for bounded SQLite metadata/WAL updates after admission.
        return used + upload_remaining + job_remaining + MIB


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open('rb') as stream:
        for part in iter(lambda: stream.read(MIB), b''):
            digest.update(part)
    return digest.hexdigest()


def validate_media(path: Path, kind: str):
    if kind in LAYER_UPLOADS:
        if kind in ('splat', 'repair'):
            from .splat_repair import validate_upload
        elif kind in ('survey', 'localization'):
            from .localization_job import validate_upload
        elif kind in ('motion', 'retarget'):
            from .motion_retarget import validate_upload
        elif kind == 'site-camera-options':
            from .site_camera_job import validate_upload
        else:
            from .biomechanics import validate_upload
        try:
            return validate_upload(path, kind)
        except (OSError, ValueError, TypeError, OverflowError, RecursionError) as error:
            raise HTTPException(422, str(error)[:300])
    if kind in ('ifc', 'asbuilt'):
        from .asbuilt_jobs import validate_upload
        try:
            validate_upload(path, kind)
        except (OSError, ValueError, TypeError) as error:
            raise HTTPException(422, str(error)[:300])
        return
    if kind == 'replay':
        from .demo_replay import read_json, validate_options
        try:
            validate_options(read_json(path, 8192))
        except (OSError, ValueError, TypeError) as error:
            raise HTTPException(422, str(error)[:300])
        return
    if kind == 'capture':
        from .native_capture import read_metadata
        try:
            read_metadata(path)
        except (OSError, ValueError) as error:
            raise HTTPException(422, str(error)[:300])
        return
    if kind == 'cloud':
        # A browser point-cloud hand-off is data, not media: parse it strictly and refuse anything outside the schema.
        try:
            load_arena_cloud(path)
        except (OSError, ValueError) as error:
            raise HTTPException(422, str(error)[:300])
        return
    with path.open('rb') as stream:
        header = stream.read(32)
    if kind == 'image':
        valid = header.startswith((b'\xff\xd8\xff', b'\x89PNG\r\n\x1a\n')) or (header[:4] == b'RIFF' and header[8:12] == b'WEBP')
    else:
        valid = header.startswith(b'\x1aE\xdf\xa3') or header[4:8] == b'ftyp'
    if not valid:
        raise HTTPException(422, 'File signature does not match a supported image or video. Convert the source first.')


def validate_layer_inputs(engine, checked, source_job):
    """Reject incomplete layer combinations before reserving any compute job."""
    kinds = sorted(kind for kind, _ in checked)
    data = dict(checked)
    if engine == 'slamer-v2':
        if kinds != ['video'] and not (3 <= len(kinds) <= 12 and all(k == 'image' for k in kinds)):
            raise HTTPException(422, 'SLAMer requires one walkthrough video or 3 to 12 overlapping photographs.')
    elif engine in ('registered-visual-mesh', 'registered-semantic-room'):
        if kinds != ['cloud'] or source_job is None:
            raise HTTPException(422, 'This engine requires one measured camera cloud and its completed source job.')
    elif engine == 'splat-repair':
        if kinds != ['repair', 'splat']:
            raise HTTPException(422, 'Splat repair requires one splat and one repair request.')
        from .splat_repair import validate_options
        try:
            options = validate_options(data['repair'], data['splat']['vertices'])
            if options['sourceSha256'] != data['splat']['sha256']:
                raise ValueError('Repair request must bind the exact original Gaussian PLY.')
        except (ValueError, TypeError) as error:
            raise HTTPException(422, str(error)[:300])
    elif engine == 'site-camera-detection':
        from .site_camera_job import validate_request_inputs
        try:
            validate_request_inputs(checked, has_source=source_job is not None)
        except (ValueError, TypeError, OverflowError) as error:
            raise HTTPException(422, str(error)[:300]) from None
    elif engine == 'motion-retarget':
        if kinds != ['motion', 'retarget']:
            raise HTTPException(422, 'Motion retargeting requires one motion and one retarget request.')
        fps = data['retarget'].get('fps')
        if fps is not None and not math.isclose(fps, data['motion']['fps'], rel_tol=1e-5, abs_tol=1e-5):
            raise HTTPException(422, 'Requested FPS disagrees with the uploaded motion timing.')
    elif engine == 'biomechanics':
        required = ['biomech-model', 'biomech-motion', 'biomech-options']
        if kinds not in (sorted(required), sorted(required + ['biomech-loads'])) or source_job is not None:
            raise HTTPException(422, 'Movement analysis requires one body model, motion and options, with optional force inputs.')
        from .biomechanics import validate_inputs
        try:
            validate_inputs(data)
        except (ValueError, TypeError, OverflowError, RecursionError) as error:
            raise HTTPException(422, str(error)[:300])
    elif engine == 'localization-map':
        if 'localization' not in data:
            raise HTTPException(422, 'Localization requires its reviewed request or recording.')
        from robotics.localization.contracts import RECORDING_SCHEMA
        options = data['localization']
        recording = options.get('schema') == RECORDING_SCHEMA
        if kinds != (['localization'] if recording else ['localization', 'survey']):
            raise HTTPException(422, 'Localization needs one survey and request, or one source-bound recording.')
        if not recording and options['scanSha256'] != data['survey']['sha256']:
            raise HTTPException(422, 'Localization request must bind the exact original registered survey.')
        needs_source = recording or options.get('sceneSha256') is not None
        if needs_source != (source_job is not None):
            raise HTTPException(422, 'Bind the exact completed source job for a recording or scene-bound map; scan-local maps take no source job.')


def configured_engines(config):
    engines = {'inspect': {'id': 'inspect', 'label': 'Capture integrity (no AI)', 'available': True, 'input_kinds': ['image', 'video'], 'max_inputs': 12}}
    if not config:
        return engines
    entries = json.loads(Path(config).read_text())
    if not isinstance(entries, list) or len(entries) > 16:
        raise ValueError('Adapter configuration must contain at most 16 entries.')
    for entry in entries:
        eid = entry.get('id', '')
        command = entry.get('command', [])
        if not SAFE_NAME.fullmatch(eid) or eid in engines or not isinstance(command, list) or not command or not all(isinstance(x, str) and len(x) < 4096 for x in command):
            raise ValueError('Invalid trusted adapter configuration.')
        if not Path(command[0]).is_absolute() or not Path(command[0]).is_file():
            raise ValueError('Adapter executable must be an existing absolute path.')
        kinds = entry.get('input_kinds', [])
        if not isinstance(kinds, list) or not kinds or any(not isinstance(k, str) or k not in UPLOAD_SUFFIXES for k in kinds):
            raise ValueError('Invalid adapter input kinds.')
        # Secrets this adapter alone receives from the worker's environment, by name (for example ANTHROPIC_API_KEY).
        secrets_ = entry.get('secrets', [])
        if not isinstance(secrets_, list) or len(secrets_) > 4 or not all(isinstance(x, str) and SECRET_NAME.fullmatch(x) for x in secrets_):
            raise ValueError('Adapter secrets must be up to four environment variable names.')
        naming = entry.get('object_naming')
        if naming is not None and not (isinstance(naming, dict) and set(naming) <= {'provider', 'model'}
                                       and all(isinstance(v, str) and 0 < len(v) <= 80 for v in naming.values())):
            raise ValueError('object_naming must name a provider and a model.')
        detection = entry.get('object_detection')
        if detection is not None and not (isinstance(detection, dict) and set(detection) <= {'provider', 'model'}
                                          and all(isinstance(v, str) and 0 < len(v) <= 80 for v in detection.values())):
            raise ValueError('object_detection must name a provider and a model.')
        if entry.get('source_job') not in (None, True, False):
            raise ValueError('source_job must be true or false.')
        for feature in ('dimension_checks', 'bim_review', 'registered_survey_cloud'):
            if feature in entry and type(entry[feature]) is not bool:
                raise ValueError(f'{feature} must be true or false.')
        engines[eid] = {**entry, 'available': entry.get('enabled') is True and entry.get('license_reviewed') is True,
                        'max_inputs': min(12, max(1, int(entry.get('max_inputs', 1)))),
                        'timeout_seconds': min(3600, max(1, int(entry.get('timeout_seconds', 1800))))}
    return engines


def directory_bytes(directory):
    """Bytes in regular files under directory. The adapter keeps writing and deleting while this runs, so a file or
    folder that vanishes between listing and stat simply no longer counts."""
    total = 0
    for root, _, files in os.walk(directory):  # os.walk skips folders that disappear mid-walk
        for name in files:
            try:
                info = os.lstat(os.path.join(root, name))
            except FileNotFoundError:
                continue
            if stat.S_ISREG(info.st_mode):
                total += info.st_size
    return total


def visual_metadata(entry):
    """Keep adapter display hints bounded; they never certify geometry or scale."""
    if 'representation' not in entry:
        return {}
    if entry['representation'] not in ['point-cloud', 'gaussian-splat', 'triangle-mesh']:
        raise ValueError('Unknown visual representation.')
    # An adapter may say its output is in metres (a scene compiled from a user-measured cloud); that stays a hint, and
    # metric_verified is always false. Anything else reads as arbitrary.
    result = {'representation': entry['representation'], 'units': 'm' if entry.get('units') == 'm' else 'arbitrary'}
    if 'coordinate_frame' in entry:
        if entry['coordinate_frame'] not in ['right-handed-y-up', 'right-handed-z-up', 'colmap', 'unknown']:
            raise ValueError('Unknown visual coordinate frame.')
        result['coordinate_frame'] = entry['coordinate_frame']
    if 'point_count' in entry:
        if type(entry['point_count']) is not int or not 1 <= entry['point_count'] <= 20_000_000:
            raise ValueError('Invalid visual point count.')
        result['point_count'] = entry['point_count']
    if 'bounds' in entry:
        bounds = entry['bounds']
        if not isinstance(bounds, dict) or set(bounds) != {'min', 'max'}:
            raise ValueError('Invalid visual bounds.')
        for axis in ['min', 'max']:
            values = bounds[axis]
            if (not isinstance(values, list) or len(values) != 3
                    or any(type(value) not in [float, int] or not math.isfinite(value) or abs(value) > MAX_PREVIEW_COORDINATE for value in values)):
                raise ValueError('Invalid visual bounds.')
        if any(low > high for low, high in zip(bounds['min'], bounds['max'])):
            raise ValueError('Invalid visual bounds.')
        result['bounds'] = bounds
    return result


def create_app(*, root: Path | None = None, token: str | None = None, adapters: str | None = None, tenants: str | None = None, ttl: int = 86400,
               storage_limit: int | None = None, job_limit: int = 4 * 1024 ** 3):
    token = token or os.environ.get('WORLD_WORKER_TOKEN', '')
    if storage_limit is None:  # WORLD_STORAGE_BYTES: below the disk's size, e.g. 9 GiB on a 10 GB Railway volume
        value = os.environ.get('WORLD_STORAGE_BYTES', '')
        storage_limit = int(value) if value.isdigit() else 20 * 1024 ** 3
    if len(token) < 32:
        raise RuntimeError('Set WORLD_WORKER_TOKEN to a random secret of at least 32 characters.')
    if type(storage_limit) is not int or type(job_limit) is not int or not 0 < job_limit < storage_limit - MIB:
        raise ValueError('Storage capacity must exceed the positive job budget plus metadata reserve.')
    engines = configured_engines(adapters or os.environ.get('WORLD_ADAPTERS_FILE'))
    # Pinned operator-installed packages only; no downloads from user jobs.
    simready_assets, simready_error = [], None
    if engines.get('omniverse-pack', {}).get('available'):
        try:
            from .omniverse_pack import installed_assets
            simready_assets = installed_assets(Path('/opt/brainsnn-simready'))
        except Exception as error:
            logging.getLogger(__name__).warning('SimReady catalog unavailable (%s)', type(error).__name__)
            simready_error = 'Installed library failed verification; library additions unavailable.'
    identities = Identities(token, tenants or os.environ.get('WORLD_TENANTS_FILE'), engines, storage_limit)
    # Never sign capabilities with a credential handed to any browser, including
    # the legacy operator credential. Restart intentionally expires old tickets.
    ticket_key = secrets.token_bytes(32)
    store = Store(root or Path(os.environ.get('WORLD_WORKER_DIR', './world-worker-data')))
    queue: asyncio.Queue = asyncio.Queue(maxsize=8)
    processes = {}
    running = set()
    io_lock = asyncio.Lock()

    def check_storage(extra=0, principal=None):
        if store.storage_commitment(job_limit, running) + extra > storage_limit:
            raise HTTPException(429, 'Worker disk budget is reserved or full. Delete finished jobs or cancel pending work.')
        if principal and store.storage_commitment(job_limit, running, principal.owner_id) + extra > principal.limits['storage_bytes']:
            raise HTTPException(429, 'Owner disk budget is reserved or full. Delete finished jobs or cancel pending work.')

    def require_engine(principal, engine):
        if engine not in principal.engines:
            raise HTTPException(403, 'This credential is not authorized for that engine.')

    def check_owner_jobs(principal, *, adding=False):
        owned = list(store.db.execute('SELECT id,status FROM jobs WHERE owner_id=?', (principal.owner_id,)))
        active = sum(row['status'] in ACTIVE or row['id'] in running for row in owned)
        if len(owned) + int(adding) > principal.limits['job_count'] or active + int(adding) > principal.limits['active_jobs']:
            raise HTTPException(429,'Owner job quota reached. Finish or cancel active work and delete old jobs.')

    def check_execution_storage(directory):
        total = directory_bytes(directory)
        if total > job_limit:
            raise ValueError('Adapter exceeded its disk budget.')
        if store.storage_commitment(job_limit, running) > storage_limit:
            raise ValueError('Worker global disk budget was exceeded during execution.')

    async def stop_process(jid):
        proc = processes.get(jid)
        if proc and proc.returncode is None:
            try:
                if os.name == 'posix': os.killpg(proc.pid, signal.SIGTERM)
                else: proc.terminate()
                await asyncio.wait_for(proc.wait(), 3)
            except (ProcessLookupError, asyncio.TimeoutError):
                if proc.returncode is None:
                    if os.name == 'posix': os.killpg(proc.pid, signal.SIGKILL)
                    else: proc.kill()
                    await proc.wait()

    def artifact_manifest(out):
        manifest = out / 'manifest.json'
        if not manifest.is_file() or manifest.is_symlink() or manifest.stat().st_size > MIB:
            raise ValueError('Adapter did not write a bounded manifest.json.')
        value = json.loads(manifest.read_text())
        entries = value.get('artifacts') if isinstance(value, dict) else None
        if not isinstance(entries, list) or not 1 <= len(entries) <= MAX_ARTIFACTS:
            raise ValueError(f'Adapter manifest requires 1 to {MAX_ARTIFACTS} artifacts.')
        result = []
        seen = set()
        for entry in entries:
            if not isinstance(entry, dict):
                raise ValueError('Invalid artifact entry.')
            name = entry.get('name', '')
            if not isinstance(name, str) or not SAFE_NAME.fullmatch(name) or name in seen or Path(name).suffix.lower() not in ['.json','.ply','.spz','.splat','.ksplat','.glb','.usda','.ifc','.3dm','.dxf','.png','.jpg','.mp4','.csv','.pgm','.yaml','.zip','.txt','.pdf','.pcd','.bvh','.osim','.mot','.sto','.npz']:
                raise ValueError('Unsafe artifact name or type.')
            seen.add(name)
            path = out / name
            if path.is_symlink() or not path.is_file() or path.resolve().parent != out.resolve() or not 0 < path.stat().st_size <= 3 * 1024 ** 3:
                raise ValueError('Missing, oversized or unsafe artifact.')
            result.append({'name': name, 'size': path.stat().st_size, 'sha256': sha256_file(path),
                           'kind': str(entry.get('kind', 'visual'))[:40],
                           **visual_metadata(entry), 'provenance': 'unverified-output', 'metric_verified': False})
        return result

    async def execute(jid):
        directory = store.root / 'jobs' / jid
        out = directory / 'output'
        try:
            async with io_lock:
                try:
                    job = store.job(jid)
                except HTTPException as error:
                    if error.status_code == 404: return  # Cancelled/deleted queued job.
                    raise
                if job['status'] != 'queued': return
                try:
                    principal = identities.owner(job['owner_id'])
                    if principal is None or job['engine'] not in principal.engines:
                        store.state(jid, 'failed', 'Owner access or engine authorization was revoked before execution.')
                        return
                    check_owner_jobs(principal)
                    check_storage(principal=principal)
                except HTTPException:
                    store.state(jid, 'failed', 'Reserved capacity or owner quota is no longer available; execution did not start.')
                    return
                store.state(jid, 'running')
                running.add(jid)
            directory.mkdir(exist_ok=True)
            out.mkdir(exist_ok=True)
            items = [store.upload(i, job['owner_id']) for i in job['upload_ids']]
            inputs = []
            for item in items:
                path = store.upload_path(item['id'], job['owner_id'])
                validate_media(path, item['kind'])
                inputs.append({'path': str(path), 'name': item['name'], 'kind': item['kind'], 'size': item['size']})
            request = {'schema': 'brainsnn.adapter.v1', 'inputs': inputs, 'output_dir': str(out)}
            if job.get('source_job'):
                # Read-only access to the same owner's earlier job, checked again here: if it was deleted since, the
                # adapter runs without it and says so.
                try:
                    source = store.job(job['source_job'], job['owner_id'])
                    request['source'] = {'job': source['id'], 'engine': source['engine'], 'path': str(store.root / 'jobs' / source['id'])}
                    if job['engine'] in ('demo-replay', 'asbuilt-evidence'):
                        # Follow only server-stored same-owner job relationships.
                        # Browser options never select a filesystem path or a
                        # second owner's reconstruction, even after BIM rebuilds.
                        ancestor, seen = source, set()
                        for _ in range(8):
                            if ancestor['id'] in seen or ancestor['status'] != 'complete':
                                break
                            seen.add(ancestor['id'])
                            parent = store.root / 'jobs' / ancestor['id']
                            if (parent / 'output/camera-frames.json').is_file():
                                request['source']['reconstruction'] = {'job': ancestor['id'], 'engine': ancestor['engine'], 'path': str(parent)}
                                break
                            if not ancestor.get('source_job'):
                                break
                            ancestor = store.job(ancestor['source_job'], job['owner_id'])
                        else:
                            ancestor = None
                        if 'reconstruction' not in request['source']:
                            request['source']['reconstruction'] = {'missing': True}
                except HTTPException:
                    request['source'] = {'job': job['source_job'], 'missing': True}
            request_file = directory / 'input.json'
            request_file.write_text(json.dumps(request))
            if job['engine'] == 'inspect':
                rows = []
                for item in inputs:
                    rows.append({k: v for k, v in item.items() if k != 'path'} | {'sha256': await asyncio.to_thread(sha256_file, Path(item['path']))})
                (out / 'capture-integrity.json').write_text(json.dumps({'schema': 'brainsnn.capture.v1', 'sources': rows, 'model_executed': False, 'claim': 'File integrity only; no geometry or semantic inference.'}, indent=2))
                (out / 'manifest.json').write_text(json.dumps({'artifacts': [{'name': 'capture-integrity.json', 'kind': 'integrity'}]}))
            else:
                entry = engines[job['engine']]
                command = [arg.replace('{input_manifest}', str(request_file)).replace('{output_dir}', str(out)) for arg in entry['command']]
                # The worker secret is deliberately excluded from adapter environments.
                env = {k: v for k, v in os.environ.items() if k in ['PATH','HOME','SYSTEMROOT','CUDA_VISIBLE_DEVICES','LD_LIBRARY_PATH','HF_HOME','WORLD_DEPTH_MODEL_DIR','WORLD_MAPANYTHING_SOURCE_DIR','WORLD_MAPANYTHING_MODEL_DIR','WORLD_DINOV2_SOURCE_DIR','WORLD_LINGBOT_SOURCE_DIR','WORLD_LINGBOT_MODEL_PATH','WORLD_LINGBOT_BACKEND','WORLD_VLM_ENABLED','WORLD_VLM_BASE_URL','WORLD_VLM_MODEL','WORLD_VLM_REVISION','WORLD_VLM_API_KEY']}
                if job['engine'] in ('splat-repair', 'motion-retarget', 'biomechanics'):
                    env.update({k: os.environ[k] for k in NUMERICAL_ENV if k in os.environ})
                if job['engine'] == 'motion-retarget':
                    env.update({k: os.environ[k] for k in SOMA_ENV if k in os.environ})
                env.update({'PYTHONUNBUFFERED':'1','HF_HUB_OFFLINE':'1','TRANSFORMERS_OFFLINE':'1'})
                env.update({k: os.environ[k] for k in entry.get('secrets', []) if os.environ.get(k)})
                with (directory / 'operator.log').open('wb') as log:
                    proc = await asyncio.create_subprocess_exec(*command, cwd=str(directory), env=env, stdout=log, stderr=log, start_new_session=os.name=='posix')
                    processes[jid] = proc
                    start = time.monotonic()
                    while proc.returncode is None:
                        await asyncio.sleep(.2)
                        if store.job(jid)['status'] == 'cancelled': await stop_process(jid); return
                        if time.monotonic()-start > entry['timeout_seconds']: raise TimeoutError('Adapter exceeded its time budget.')
                        async with io_lock:
                            check_execution_storage(directory)
                    if proc.returncode: raise ValueError('Adapter failed. Check operator logs; no successful output was claimed.')
            if store.job(jid)['status'] == 'cancelled': return
            async with io_lock:
                check_execution_storage(directory)
            artifacts = await asyncio.to_thread(artifact_manifest, out)
            if store.job(jid)['status'] != 'cancelled': store.state(jid, 'complete', artifacts=artifacts)
        except asyncio.CancelledError:
            await stop_process(jid)
            if store.job(jid)['status'] != 'cancelled': store.state(jid,'failed','Worker stopped during execution.')
            raise
        except Exception as error:
            await stop_process(jid)
            if store.job(jid)['status'] != 'cancelled': store.state(jid, 'failed', str(error)[:300])
        finally:
            processes.pop(jid, None)
            running.discard(jid)

    async def runner():
        while True:
            jid = await queue.get()
            try:
                await execute(jid)
            except Exception:
                # A stale queue item or per-job IO failure must not stop all work.
                # execute owns child cleanup; this is the final queue-service guard.
                logging.getLogger(__name__).exception('Unexpected worker job failure: %s', jid)
            finally: queue.task_done()

    async def maintenance():
        while True:
            await asyncio.sleep(60)
            async with io_lock: store.prune(ttl, running)

    @asynccontextmanager
    async def lifespan(app):
        store.prune(ttl)
        task = asyncio.create_task(runner()); cleanup = asyncio.create_task(maintenance())
        yield
        task.cancel(); cleanup.cancel()
        await asyncio.gather(task, cleanup, return_exceptions=True)
        store.db.close()

    app = FastAPI(title='BrainSNN World Worker', lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
    app.state.store = store

    @app.middleware('http')
    async def security(request: Request, call_next):
        is_download = request.url.path.startswith('/v1/download/') and request.method in ['GET','HEAD']
        needs_auth = request.method != 'OPTIONS' and request.url.path != '/healthz' and not is_download
        def authorize():
            try:
                principal = identities.authenticate(request.headers.get('authorization', '')) if len(request.headers.getlist('authorization')) == 1 else None
            except (OSError, ValueError):
                return JSONResponse({'detail':'Tenant access configuration is unavailable.'},503)
            if principal is None: return JSONResponse({'detail':'Unauthorized.'},401)
            request.state.principal = principal
            return None
        if needs_auth:
            failure = authorize()
            if failure is not None: return failure
        limit = 4*MIB if request.method == 'PUT' and request.url.path.startswith('/v1/uploads/') else 16384
        if request.method in ['POST','PUT','PATCH']:
            length = request.headers.get('content-length')
            if length is None or not length.isdigit(): return JSONResponse({'detail':'Content-Length is required.'},411)
            if int(length)>limit:return JSONResponse({'detail':'Request exceeds the body limit.'},413)
            # Guard both declared and actual body sizes before JSON or media parsing.
            data=bytearray()
            async for chunk in request.stream():
                data.extend(chunk)
                if len(data)>limit:return JSONResponse({'detail':'Request exceeds the body limit.'},413)
            request._body=bytes(data)
            # A caller can stall its request body across a registry edit. Refresh
            # identity, engine grants and budgets after the await, at admission.
            if needs_auth:
                failure = authorize()
                if failure is not None: return failure
        response = await call_next(request)
        response.headers['Cache-Control']='no-store'
        response.headers['X-Content-Type-Options']='nosniff'
        response.headers['Referrer-Policy']='no-referrer'
        return response

    origins=[v.strip() for v in os.environ.get('WORLD_ALLOWED_ORIGINS','https://www.brainsnn.com,https://brainsnn.com,http://127.0.0.1:8765,http://localhost:8765').split(',') if v.strip()]
    if '*' in origins:raise RuntimeError('Wildcard origins are not supported.')
    app.add_middleware(CORSMiddleware, allow_origins=origins, allow_methods=['GET','HEAD','POST','PUT','DELETE'], allow_headers=['Authorization','Content-Type','Idempotency-Key'], allow_credentials=False)

    @app.get('/healthz')
    async def health(): return {'status':'ok','public_processing':False}

    @app.get('/v1/capabilities')
    async def capabilities(request:Request):
        principal = request.state.principal
        return {'api_version':'brainsnn.worker.v1','operator_only':True,
                'idempotency': {'supported': True, 'retention_seconds': IDEMPOTENCY_SECONDS,
                                'operations': ['create-upload', 'create-job', 'start-job']},
                'access_mode':'operator' if principal.owner_id == OPERATOR_OWNER else 'tenant',
                'owner_id':principal.owner_id, 'owner_limits':principal.limits,
                **({'simready_assets':simready_assets,'simready_error':simready_error}
                   if 'omniverse-pack' in principal.engines and engines.get('omniverse-pack',{}).get('available') else {}),
                'engines':[{**{k:e.get(k) for k in ['id','label','available','input_kinds','max_inputs']},
                            # Naming is offered only when the adapter's secrets are actually set on this worker.
                            **({'object_naming':e['object_naming']} if e.get('object_naming') and all(os.environ.get(x) for x in e.get('secrets', [])) else {}),
                            # A detector on the worker needs no secret, and no frame leaves the worker.
                            **({'object_detection':e['object_detection']} if e.get('object_detection') else {})}
                            | {feature: True for feature in ('dimension_checks', 'bim_review', 'registered_survey_cloud') if e.get(feature) is True}
                           for e in engines.values() if e['id'] in principal.engines],
                'limits':{'file_bytes':FILE_BYTES,'video_bytes':VIDEO_BYTES,'chunk_bytes':4*MIB,'retention_seconds':ttl,'concurrent_jobs':1,'storage_bytes':storage_limit,'job_bytes':job_limit,
                          'upload_kind_bytes': {kind: limit for kind, (engine, limit) in LAYER_UPLOADS.items()
                                                if engine in principal.engines and engines.get(engine, {}).get('available')}}, 'model_validation':'Adapter configuration is not a quality or hardware benchmark.'}

    @app.post('/v1/uploads',status_code=201)
    async def create_upload(body: UploadBody, request:Request):
        principal = request.state.principal
        request_key, body_hash = idempotency_request(request, body.model_dump())
        suffix=Path(body.name).suffix.lower()
        if suffix not in UPLOAD_SUFFIXES[body.kind]: raise HTTPException(422,'Unsupported file type.')
        if body.kind in LAYER_UPLOADS:
            layer, maximum = LAYER_UPLOADS[body.kind]
            configured = engines.get(layer, {})
            if layer not in principal.engines or not configured.get('available') or body.kind not in configured.get('input_kinds', []):
                raise HTTPException(403,'This upload requires its configured and authorized processing engine.')
            if body.size > maximum:
                raise HTTPException(422, f'{body.kind} input exceeds its {maximum}-byte limit.')
        if body.kind in ('ifc', 'asbuilt'):
            if not {'asbuilt-update','asbuilt-evidence'} & set(principal.engines):
                raise HTTPException(403,'As-built uploads require an authorized review engine.')
            if body.size > (16*MIB if body.kind == 'ifc' else MIB):
                raise HTTPException(422,'As-built input exceeds its IFC or request limit.')
        if body.kind=='replay' and body.size>8192: raise HTTPException(422,'Replay requests are limited to 8 KiB.')
        if body.kind=='capture' and body.size>MIB: raise HTTPException(422,'Native capture metadata is limited to 1 MiB.')
        if body.kind=='cloud' and body.size>ARENA_CLOUD_MAX_BYTES: raise HTTPException(422,'Point-cloud hand-offs are limited to 16 MiB.')
        if body.kind!='video' and body.size>FILE_BYTES: raise HTTPException(422,'Photos are limited to 200 MiB; videos to 2 GiB.')
        async with io_lock:
            store.prune(ttl, running)
            replay = store.replay(principal.owner_id, request_key, '/v1/uploads', body_hash)
            if replay is not None: return replay
            count,reserved=store.db.execute('SELECT COUNT(*),COALESCE(SUM(size),0) FROM uploads').fetchone()
            if count>=50 or reserved+body.size>UPLOADS_BYTES:raise HTTPException(429,'Upload quota reached. Delete old sources or wait for expiry.')
            count,reserved=store.db.execute('SELECT COUNT(*),COALESCE(SUM(size),0) FROM uploads WHERE owner_id=?',(principal.owner_id,)).fetchone()
            if count >= principal.limits['upload_count'] or reserved + body.size > principal.limits['upload_bytes']:
                raise HTTPException(429,'Owner upload quota reached. Delete old sources or wait for expiry.')
            check_storage(body.size, principal)
            uid=secrets.token_hex(16)
            (store.root/'uploads'/uid).touch(mode=0o600)
            try:
                with store.db:
                    store.db.execute('INSERT INTO uploads (id,name,kind,size,offset,created,owner_id) VALUES (?,?,?,?,?,?,?)',(uid,body.name,body.kind,body.size,0,time.time(),principal.owner_id))
                    store.remember(principal.owner_id, request_key, '/v1/uploads', body_hash, 'upload', uid)
            except Exception:
                (store.root/'uploads'/uid).unlink(missing_ok=True)
                raise
            return store.upload(uid, principal.owner_id)

    @app.get('/v1/uploads/{uid}')
    async def upload_status(uid:str,request:Request):return store.upload(uid, request.state.principal.owner_id)

    @app.put('/v1/uploads/{uid}')
    async def put_upload(uid:str,offset:int,request:Request):
        principal = request.state.principal
        data=await request.body()
        if not data:raise HTTPException(422,'Empty upload chunk.')
        async with io_lock:
            item=store.upload(uid, principal.owner_id)
            if store.in_use(uid, running):raise HTTPException(409,'This upload belongs to an active or stopping job.')
            if offset!=item['offset']:raise HTTPException(409,'Upload offset mismatch. Read upload status to resume.')
            if offset+len(data)>item['size']:raise HTTPException(413,'Chunk exceeds the declared file size.')
            check_storage(principal=principal)  # Full declared size was reserved at upload admission.
            path=store.upload_path(uid, principal.owner_id)
            with path.open('r+b') as f:
                f.truncate(offset);f.seek(offset);f.write(data);f.flush();os.fsync(f.fileno())
            store.db.execute('UPDATE uploads SET offset=? WHERE id=? AND owner_id=?',(offset+len(data),uid,principal.owner_id));store.db.commit()
            return store.upload(uid, principal.owner_id)

    @app.delete('/v1/uploads/{uid}')
    async def delete_upload(uid:str,request:Request):
        owner = request.state.principal.owner_id
        async with io_lock:
            store.upload(uid, owner)  # Authorize before revealing active-job state.
            if store.in_use(uid, running):raise HTTPException(409,'Cancel the job and wait for execution to stop before deleting its sources.')
            store.upload_path(uid,owner).unlink(missing_ok=True);store.db.execute('DELETE FROM uploads WHERE id=? AND owner_id=?',(uid,owner));store.db.commit()
        return {'deleted':True}

    @app.post('/v1/jobs',status_code=201)
    async def create_job(body:JobBody,request:Request):
        principal = request.state.principal
        request_key, body_hash = idempotency_request(request, body.model_dump())
        if body.consent is not True:raise HTTPException(422,'Explicit processing consent is required.')
        engine=engines.get(body.engine)
        if not engine or not engine['available']:raise HTTPException(409,'This engine is not configured and license-approved.')
        require_engine(principal, body.engine)
        if len(set(body.upload_ids))!=len(body.upload_ids) or len(body.upload_ids)>engine['max_inputs']:raise HTTPException(422,'Invalid number of inputs.')
        async with io_lock:
            replay = store.replay(principal.owner_id, request_key, '/v1/jobs', body_hash)
            if replay is not None: return replay
            if store.db.execute('SELECT COUNT(*) FROM jobs').fetchone()[0]>=50:raise HTTPException(429,'Job quota reached. Delete finished jobs or wait for expiry.')
            check_owner_jobs(principal, adding=True)
            checked = []
            for uid in body.upload_ids:
                item=store.upload(uid, principal.owner_id)
                if item['offset']!=item['size'] or item['kind'] not in engine['input_kinds']:raise HTTPException(422,'Incomplete or unsupported source.')
                parsed = validate_media(store.upload_path(uid, principal.owner_id), item['kind'])
                if body.engine == 'site-camera-detection' and item['kind'] in ('image', 'video'):
                    parsed = item['name']
                checked.append((item['kind'], parsed))
            if body.source_job is not None:
                if engine.get('source_job') is not True:raise HTTPException(422,'This engine does not read an earlier job.')
                if store.job(body.source_job, principal.owner_id)['status']!='complete':raise HTTPException(409,'The earlier job has not completed.')
            validate_layer_inputs(body.engine, checked, body.source_job)
            check_storage(job_limit, principal)
            jid=secrets.token_hex(16)
            with store.db:
                store.db.execute('INSERT INTO jobs (id,engine,status,uploads,created,error,artifacts,owner_id,source_job) VALUES (?,?,?,?,?,?,?,?,?)',(jid,body.engine,'prepared',json.dumps(body.upload_ids),time.time(),None,'[]',principal.owner_id,body.source_job))
                store.remember(principal.owner_id, request_key, '/v1/jobs', body_hash, 'job', jid)
            return store.job(jid, principal.owner_id)

    @app.post('/v1/jobs/{jid}/start')
    async def start_job(jid:str,request:Request):
        principal = request.state.principal
        # Starting work has no parameters. A keyed retry cannot smuggle a
        # different payload into what appears to be the same operation.
        data = await request.body()
        try:
            body = json.loads(data) if data else {}
        except ValueError:
            raise HTTPException(422, 'Send an empty JSON object to start a job.') from None
        if body != {}: raise HTTPException(422, 'Send an empty JSON object to start a job.')
        request_key, body_hash = idempotency_request(request, body)
        async with io_lock:
            job=store.job(jid, principal.owner_id)
            require_engine(principal, job['engine'])
            replay = store.replay(principal.owner_id, request_key, f'/v1/jobs/{jid}/start', body_hash)
            if replay is not None: return replay
            if job['status']!='prepared':raise HTTPException(409,'Only a prepared job can start; cancelled jobs never restart.')
            if queue.full():raise HTTPException(429,'Processing queue is full.')
            check_owner_jobs(principal)
            check_storage(principal=principal)
            with store.db:
                store.db.execute("UPDATE jobs SET status='queued', error=NULL, artifacts='[]' WHERE id=?", (jid,))
                store.remember(principal.owner_id, request_key, f'/v1/jobs/{jid}/start', body_hash, 'job', jid)
            queue.put_nowait(jid)
            return store.job(jid, principal.owner_id)

    @app.get('/v1/jobs/{jid}')
    async def job_status(jid:str,request:Request):return store.job(jid, request.state.principal.owner_id)

    @app.get('/v1/jobs')
    async def list_jobs(request:Request):
        owner = request.state.principal.owner_id
        return {'jobs':[store.job(r[0], owner) for r in store.db.execute('SELECT id FROM jobs WHERE owner_id=? ORDER BY created DESC LIMIT 50',(owner,))]}

    @app.delete('/v1/jobs/{jid}')
    async def cancel_job(jid:str,request:Request):
        owner = request.state.principal.owner_id
        async with io_lock:
            job=store.job(jid, owner)
            active=job['status'] in ACTIVE
            if active:store.state(jid,'cancelled')
        if active:await stop_process(jid)
        return store.job(jid, owner)

    @app.delete('/v1/jobs/{jid}/artifacts')
    async def delete_artifacts(jid:str,request:Request):
        owner = request.state.principal.owner_id
        async with io_lock:
            job=store.job(jid, owner)
            if job['status'] in ACTIVE or jid in running:raise HTTPException(409,'Cancel the job and wait for execution to stop first.')
            shutil.rmtree(store.root/'jobs'/jid,ignore_errors=True)
            store.db.execute('DELETE FROM jobs WHERE id=? AND owner_id=?',(jid,owner));store.db.commit()
        return {'deleted':True}

    @app.post('/v1/jobs/{jid}/ticket')
    async def ticket(jid:str,body:TicketBody,request:Request):
        principal = request.state.principal
        job=store.job(jid, principal.owner_id)
        if job['status']!='complete' or body.artifact>=len(job['artifacts']):raise HTTPException(404,'Artifact not found.')
        raw=json.dumps({'owner':principal.owner_id,'credential':principal.credential_hash,'job':jid,'artifact':body.artifact,'expires':int(time.time())+60},separators=(',',':')).encode()
        payload=base64.urlsafe_b64encode(raw).decode().rstrip('=')
        sig=hmac.new(ticket_key,payload.encode(),hashlib.sha256).hexdigest()
        # Behind a reverse-proxy prefix (ASGI root_path) the ticket must stay under that prefix, as clients check.
        prefix=str(request.scope.get('root_path') or '').rstrip('/')
        return {'url':f'{prefix}/v1/download/{payload}.{sig}','expires_in':60}

    @app.api_route('/v1/download/{ticket}',methods=['GET','HEAD'])
    async def download(ticket:str):
        try:
            if len(ticket)>1024:raise ValueError()
            payload,sig=ticket.rsplit('.',1)
            if not hmac.compare_digest(sig,hmac.new(ticket_key,payload.encode(),hashlib.sha256).hexdigest()):raise ValueError()
            body=json.loads(base64.urlsafe_b64decode(payload+'='*(-len(payload)%4)))
            if not isinstance(body,dict) or set(body) != {'owner','credential','job','artifact','expires'}:raise ValueError()
            if type(body['expires']) is not int or not time.time()<body['expires']<=time.time()+65:raise ValueError()
            if not isinstance(body['owner'],str) or not identities.ticket_principal(body['owner'],body['credential']):raise ValueError()
            job=store.job(body['job'],body['owner']);index=body['artifact']
            if job['status']!='complete' or type(index) is not int or not 0<=index<len(job['artifacts']):raise ValueError()
            entry=job['artifacts'][index];path=store.root/'jobs'/job['id']/'output'/entry['name']
            if path.is_symlink() or not path.is_file():raise ValueError()
        except (OSError,ValueError,KeyError,TypeError,IndexError,HTTPException):raise HTTPException(403,'Invalid or expired download ticket.') from None
        return FileResponse(path,media_type='application/octet-stream',filename=entry['name'],headers={'Content-Security-Policy':'sandbox','Cache-Control':'private, no-store'})

    return app
