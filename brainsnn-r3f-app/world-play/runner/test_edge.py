"""HTTP tests exercise real loopback requests. Hardware services are never started."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
import hashlib
from http.client import HTTPConnection
import json
import os
from pathlib import Path
import secrets
import tempfile
import threading
import time
import unittest
from unittest.mock import patch

import edge_api
import edge_jobs
import local_dispatch
from brainsnn import Client, BrainSNNError

ROOT=Path(__file__).resolve().parent
GAME=(ROOT/'sample.json').read_bytes()
survey=json.loads(GAME)
survey['source']='survey'
survey['world']['provenance']='observed'
SURVEY=json.dumps(survey,indent=3).encode()+b'\n'


class API(unittest.TestCase):
    def setUp(self):
        d=tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.path=Path(d.name)
        self.token=secrets.token_hex(32)
        self.service=edge_api.Service(self.token,self.path,0)
        self.port=self.service.server_port
        self.api=Client(token=self.token,port=self.port)
        self.store=self.service.store
        thread=threading.Thread(target=self.service.serve_forever,kwargs={'poll_interval':.01})
        thread.start()
        self.addCleanup(self.service.server_close)
        self.addCleanup(thread.join)
        self.addCleanup(self.service.shutdown)

    @contextmanager
    def problem(self,code):
        with self.assertRaises(BrainSNNError) as cm:
            yield
        self.assertEqual(cm.exception.status,code)

    def raw(self,method,path,data=None,**headers):
        c=HTTPConnection('127.0.0.1',self.port,timeout=3)
        headers={'Authorization':'Bearer '+self.token,'Content-Type':'application/json',**headers}
        try:
            c.request(method,path,data,headers)
            r=c.getresponse()
            return r.status,json.loads(r.read())
        finally:
            c.close()

    def test_loopback_and_auth(self):
        self.assertEqual('127.0.0.1',self.service.server_address[0])
        self.assertFalse(self.api.health()['liveDispatch'])
        with self.problem(401):
            Client(port=self.port,token=secrets.token_hex(32)).health()
        self.assertEqual(403,self.raw('GET','/v1/health',Origin='https://example.invalid')[0])
        self.assertEqual(403,self.raw('GET','/v1/health',Host='example.invalid')[0])

    def test_http_limits(self):
        self.assertEqual(400,self.raw('POST','/v1/replays',GAME)[0])
        self.assertEqual(415,self.raw('POST','/v1/replays',GAME,**{'Content-Type':'text/plain'})[0])
        self.assertEqual(413,self.raw('POST','/v1/stages',b'x',**{'Content-Length':'2097153'})[0])
        self.assertEqual(400,self.raw('POST','/v1/stages',b'')[0])
        self.assertEqual(404,self.raw('POST','/v1/live')[0])
        self.assertEqual(404,self.raw('POST','/v1/jobs/'+'1'*32+'/dispatch')[0])
        self.assertEqual(401,self.raw('GET','/v1/health',Authorization='')[0])
        self.assertEqual(400,self.raw('POST','/v1/jobs/'+'1'*32+'/cancel',b'{}')[0])

    def test_replay_game_export(self):
        data=(ROOT/'delivery.json').read_bytes()
        valid=self.api.validate(data)
        self.assertFalse(valid['motionAuthorized'])
        self.assertEqual(valid['source'],'game')
        self.assertFalse(valid['stageable'])
        self.assertEqual(valid['sha256'],hashlib.sha256(data).hexdigest())
        job=self.api.replay(data,key='trip1')
        result=self.api.wait(job['id'])
        self.assertEqual(result['status'],'completed')
        stream=self.api.events(job['id'])
        self.assertEqual(stream['next'],result['last_seq'])
        self.assertFalse(stream['truncated'])
        arrived=[event['xy'] for event in stream['events'] if event['event']=='arrived']
        self.assertEqual(arrived,[[11.35,-3.9]])
        self.assertEqual(self.api.events(job['id'],after=stream['next'])['events'],[])
        self.assertEqual(self.api.cancel(job['id']),result)

    def test_return_trace(self):
        from run_trace import capture,save
        raw=(ROOT/'delivery.json').read_bytes()
        j=self.api.replay(raw,key='return-trip')['id']
        self.api.wait(j)
        with self.assertRaises(ValueError):
            capture(self.api,j,raw+b' ')
        result=capture(self.api,j,raw)
        self.assertEqual(result['job_id'],j)
        self.assertFalse(result['partial'])
        self.assertEqual(result['mode'],'offline')
        self.assertEqual(result['mission_json'].encode(),raw)
        last=result['positions'][-1]
        self.assertTrue(last['arrived'])
        self.assertEqual((last['x'],last['z']),(11.35,3.9))
        path=self.path/'trace.json'
        save(path,result)
        self.assertEqual(json.loads(path.read_bytes()),result)
        self.assertEqual(path.stat().st_mode&0o777,0o600)
        with self.assertRaises(FileExistsError):
            save(path,result)

    def test_replay_multigoal(self):
        job=self.api.replay(GAME,key='multi')
        self.assertEqual('completed',self.api.wait(job['id'])['status'])
        events=self.api.events(job['id'],after=1)['events']
        self.assertEqual([e['goal'] for e in events if e['event']=='arrived'],[1,2])
        self.assertEqual('completed',events[-1]['event'])
        with self.problem(400):
            self.api.events(job['id'],10**6)

    def test_no_remote_execution(self):
        for data in (GAME,json.dumps({**survey,'motionAuthorized':True}).encode()):
            with self.problem(422):
                self.api.stage(data,key='bad')
        j=self.api.stage(SURVEY,key='review')
        self.assertEqual('staged',self.api.wait(j['id'])['status'])
        self.assertEqual(404,self.raw('POST',f"/v1/jobs/{j['id']}/approve")[0])
        self.assertEqual('staged',self.api.status(j['id'])['status'])
        self.assertEqual('cancelled',self.api.cancel(j['id'])['status'])
        with self.assertRaises(edge_jobs.Problem):
            self.store.staged_data(j['id'],claim=True)

    def test_no_invalid_map_or_route(self):
        bad=json.loads(SURVEY)
        bad['world']['mapReviewed']=False
        crossing=json.loads(GAME)
        crossing['world']['objects'][0]['z']=3.9
        blocked=json.loads(SURVEY)
        blocked['world']['provenance']='generated'
        for data in [b'{}',b'{',b'{"x":0,"x":0}',b'{"x":NaN}',b'\xff',
                     *[json.dumps(v).encode() for v in (bad,crossing,blocked)]]:
            with self.problem(422):
                self.api.validate(data)

    def test_exact_local_export(self):
        j=self.api.stage(SURVEY,key='verified')
        out=self.path/'review.json'
        digest=local_dispatch.export(self.store,j['id'],out)
        self.assertEqual(digest,j['sha256'])
        self.assertEqual(SURVEY,out.read_bytes())
        self.assertEqual(out.stat().st_mode & 0o777,0o600)
        with self.assertRaises(FileExistsError):
            local_dispatch.export(self.store,j['id'],out)
        self.assertEqual('staged',self.api.status(j['id'])['status'])

    def test_idempotency_across_writes(self):
        j=self.api.stage(SURVEY,key='plan-1')
        retry=self.api.stage(SURVEY,key='plan-1')
        self.assertEqual(j,retry)
        with self.problem(409):
            self.api.stage(SURVEY+b' ',key='plan-1')
        with self.problem(409):
            self.api.replay(SURVEY,key='plan-1')
        with self.assertRaises(edge_jobs.Problem):
            edge_api.Service(self.token,self.path,0)

    def test_multiple_requests_same_key(self):
        with ThreadPoolExecutor(2) as pool:
            jobs=list(pool.map(lambda _:self.api.replay(GAME,key='dupe'),range(2)))
        self.assertEqual(jobs[0]['id'],jobs[1]['id'])
        self.assertEqual('completed',self.api.wait(jobs[0]['id'])['status'])

    def test_bound_review_queue(self):
        for i in range(edge_jobs.MAX_STAGED):
            self.api.stage(SURVEY,key=str(i))
        with self.problem(409):
            self.api.stage(SURVEY,key='over-quota')

    def test_cancel_replay_occupies_slot_until_stopped(self):
        entered,release=threading.Event(),threading.Event()
        execute=edge_api.execute
        def hold(*args):
            entered.set()
            self.assertTrue(release.wait(2))
            execute(*args)
        with patch('edge_api.execute',hold):
            j=self.api.replay(GAME,key='first')
            try:
                self.assertTrue(entered.wait(2))
                with self.problem(409):
                    self.api.replay(GAME,key='other')
                self.assertEqual('cancelling',self.api.cancel(j['id'])['status'])
                self.assertEqual('cancelling',self.api.cancel(j['id'])['status'])
            finally:
                release.set()
            self.assertEqual('cancelled',self.api.wait(j['id'])['status'])

    def test_mock_local_runner_uses_exact_bytes_and_cancellation(self):
        j=self.api.stage(SURVEY,key='candidate')
        def pretend(argv,report,expected_digest):
            self.assertIn('--live',argv)
            self.assertEqual(Path(argv[0]).read_bytes(),SURVEY)
            self.assertEqual(expected_digest,j['sha256'])
            self.assertEqual('running',self.api.status(j['id'])['status'])
            with self.problem(409):
                self.api.replay(GAME,key='other')
            report('pose',goal=1,xy=[1.5,-3.5])
            self.assertEqual('cancelling',self.api.cancel(j['id'])['status'])
            self.assertTrue(Path(argv[argv.index('--stop-file')+1]).exists())
            report('action_cancel',terminal_state_confirmed=True,action_cancelled=True)
            report('runner_stop',operator=True,reason='Operator stop')
            return 2
        with patch('local_dispatch.runner.main',pretend), patch('local_dispatch.runner.log'):
            rc=local_dispatch.launch(self.store,j['id'],'unit07','plant','/unused/review.json')
        self.assertEqual(rc,2)
        self.assertEqual('cancelled',self.api.status(j['id'])['status'])
        self.assertIn('action_cancel',[e['event'] for e in self.api.events(j['id'])['events']])
        with self.assertRaises(edge_jobs.Problem):
            self.store.staged_data(j['id'],claim=True)

    def test_physical_fault_and_cancel_race(self):
        for operator,cancelled in [(False,True),(True,False),(False,False)]:
            j=self.api.stage(SURVEY,key='race%d%d'%(operator,cancelled))
            def pretend(argv,report,expected_digest):
                self.api.cancel(j['id'])
                report('action_cancel',terminal_state_confirmed=True,action_cancelled=cancelled)
                report('runner_stop',operator=operator,reason='Operator stop' if operator else 'Stale localization')
                return 2
            with patch('local_dispatch.runner.main',pretend),patch('local_dispatch.runner.log'):
                local_dispatch.launch(self.store,j['id'],'unit07','plant','/unused/review.json')
            result=self.api.status(j['id'])
            self.assertEqual('failed',result['status'])
            if not operator:
                self.assertIn('Stale localization',result['error'])

    def test_uncertain_live_stop_is_not_confirmed(self):
        j=self.api.stage(SURVEY,key='uncertain')
        def pretend(argv,report,expected_digest):
            self.api.cancel(j['id'])
            report('action_cancel',terminal_state_confirmed=False)
            return 2
        with patch('local_dispatch.runner.main',pretend),patch('local_dispatch.runner.log'):
            local_dispatch.launch(self.store,j['id'],'unit07','plant','/unused/review.json')
        self.assertEqual('failed',self.api.status(j['id'])['status'])

    @staticmethod
    def long_replay():
        # Turning points of the 70 x 8 m review fixture. Its two legs run for
        # 339.325 virtual seconds, producing more events than one live window.
        z = 3.8570012099211652
        route = [dict(x=x, z=y) for x, y in (
            (1.4, 4), (1.3885204355716194, z), (35.02157098608418, z),
            (35, 4), (35.02157098608418, z), (68.65462153659675, z), (68.6, 4))]
        doc = json.loads(GAME)
        doc['world'].update(width=70, depth=8, start=route[0], objects=[])
        doc.update(robot=dict(id='test', width=.5, depth=.5, speed=.2, margin=.1),
                   goals=[route[3], route[-1]], route=route)
        return json.dumps(doc).encode()

    def test_archived_replay_through_temporary_sdk(self):
        from contextlib import redirect_stdout
        from io import StringIO
        from try_sdk import run
        output = self.path / 'trip.json'
        raw = self.long_replay()
        with redirect_stdout(StringIO()):
            record = run(raw, output)
        self.assertEqual(json.loads(output.read_bytes()), record)
        self.assertEqual(record['mission_json'].encode(), raw)
        self.assertFalse(record['partial'])
        positions = record['positions']
        self.assertEqual(len(positions), 669)
        self.assertAlmostEqual(positions[0]['stamp'], .05)
        self.assertAlmostEqual(positions[-1]['stamp'], 339.325)
        self.assertEqual([s['goal'] for s in positions if s['arrived']], [1, 2])
        self.assertTrue(all(a['stamp'] <= b['stamp'] for a, b in zip(positions, positions[1:])))

    def test_archived_replay_through_paged_api(self):
        from run_trace import capture
        raw = self.long_replay()
        job = self.api.wait(self.api.replay(raw, key='archive')['id'])
        identifier = job['id']
        self.assertEqual(job['last_seq'], 676)
        live = self.api.events(identifier)
        self.assertTrue(live['truncated'])
        self.assertEqual(live['events'][0]['seq'], 165)
        cursor, events = 0, []
        while cursor < job['last_seq']:
            page = self.api.events(identifier, after=cursor, history=True)
            self.assertFalse(page['truncated'])
            self.assertGreater(page['next'], cursor)
            events.extend(page['events'])
            cursor = page['next']
        self.assertEqual([e['seq'] for e in events], list(range(1, 677)))
        self.assertEqual([e['event'] for e in events if e['event'] != 'pose'],
                         ['queued', 'running', 'checking', 'dispatch', 'arrived',
                          'dispatch', 'arrived', 'complete', 'completed'])
        self.assertEqual(events[-1]['event'], 'completed')
        self.assertFalse(capture(self.api, identifier, raw)['partial'])

    def test_archived_event_limit_and_job_eviction(self):
        from run_trace import capture
        with patch('edge_jobs.MAX_HISTORY', 12), patch('edge_jobs.MAX_EVENTS', 7), patch('edge_jobs.MAX_JOBS', 1):
            job = self.api.wait(self.api.replay(GAME, key='one')['id'])
            identifier = job['id']
            page = self.api.events(identifier, history=True)
            self.assertTrue(page['truncated'])
            self.assertEqual(len(page['events']), 12)
            self.assertEqual(len(self.api.events(identifier)['events']), 7)
            self.assertTrue(capture(self.api, identifier, GAME)['partial'])
            with self.store.transaction(read=True) as db:
                self.assertEqual(db.execute('SELECT count(*) FROM events WHERE id=?', (identifier,)).fetchone()[0], 12)
            self.api.wait(self.api.replay(GAME, key='two')['id'])
            with self.problem(404):
                self.api.events(identifier, history=True)
            with self.store.transaction(read=True) as db:
                self.assertEqual(db.execute('SELECT count(*) FROM events WHERE id=?', (identifier,)).fetchone()[0], 0)

    def test_event_history_still_uses_authenticated_loopback(self):
        job = self.api.wait(self.api.replay(GAME, key='restricted')['id'])
        uri = '/v1/jobs/' + job['id'] + '/events'
        header = {'BrainSNN-Event-View': 'history'}
        self.assertEqual(self.raw('GET', uri, Authorization='', **header)[0], 401)
        self.assertEqual(self.raw('GET', uri, Origin='https://example.invalid', **header)[0], 403)
        self.assertEqual(self.raw('GET', uri, **{'BrainSNN-Event-View': 'anything'})[0], 400)
        with self.problem(400):
            self.api.events(job['id'], after=10000, history=True)

    def test_mission_history_limits(self):
        with patch('edge_jobs.MAX_JOBS',2),patch('edge_jobs.MAX_EVENTS',7):
            jobs=[self.api.wait(self.api.replay(GAME,key=str(i))['id']) for i in range(3)]
            with self.problem(404):
                self.api.status(jobs[0]['id'])
            page=self.api.events(jobs[-1]['id'])
            self.assertTrue(page['truncated'])
            self.assertEqual(7,len(page['events']))

    def test_recovery_never_auto_starts(self):
        m,_=edge_jobs.inspect_mission(GAME)
        replay,_=self.store.submit(GAME,m,'stopped','replay')
        self.store.recover_replays()
        self.assertEqual('failed',self.api.status(replay['id'])['status'])
        stage=self.api.stage(SURVEY,key='persist')
        self.store.staged_data(stage['id'],claim=True)
        self.store.recover_replays()
        self.assertEqual('running',self.api.status(stage['id'])['status'])
        with self.problem(409):
            self.api.replay(GAME,key='while-active')

    def test_openapi_matches_http_objects(self):
        spec=json.loads((ROOT/'openapi.json').read_bytes())
        self.assertEqual(spec['security'],[{'bearer':[]}])
        self.assertEqual(set(spec['paths']),{
            '/v1/health','/v1/missions/validate','/v1/replays','/v1/stages',
            '/v1/jobs/{id}','/v1/jobs/{id}/events','/v1/jobs/{id}/cancel'})
        schemas=spec['components']['schemas']
        def check(name,value):
            self.assertTrue(set(schemas[name]['required']) <= set(value))
            self.assertTrue(set(value) <= set(schemas[name]['properties']))
        check('Health',self.api.health())
        check('Validation',self.api.validate(GAME))
        headers={'Idempotency-Key':'contract'}
        code,j=self.raw('POST','/v1/replays',GAME,**headers)
        self.assertEqual(code,202)
        check('Job',j)
        code,retry=self.raw('POST','/v1/replays',GAME,**headers)
        self.assertEqual(code,200)
        self.assertEqual(j['id'],retry['id'])
        self.assertEqual('completed',self.api.wait(j['id'])['status'])
        page=self.api.events(j['id'])
        check('EventPage',page)
        for event in page['events']:
            check('Event',event)

    def test_private_state_required(self):
        public=self.path/'public'
        public.mkdir()
        public.chmod(0o755)
        with self.assertRaises(ValueError):
            edge_jobs.Inbox(public)
        with self.assertRaises(ValueError):
            edge_api.Service('too-short',self.path,0)

    def test_staging_rejects_nonrectangular_floor(self):
        d=json.loads(SURVEY)
        d['world']['floor']=[[0,0],[12,0],[13,1],[13,8],[0,8]]
        raw=json.dumps(d).encode()
        self.assertFalse(self.api.validate(raw)['stageable'])
        with self.problem(422):
            self.api.stage(raw,key='invalid-floor')

    def test_sdk_input_checks(self):
        with self.assertRaises(TypeError):
            self.api.validate(json.loads(GAME))
        with self.assertRaises(ValueError):
            self.api.status('../status')
        with self.assertRaises(ValueError):
            self.api.replay(GAME,key='x\ninjected')
        with self.assertRaises(ValueError):
            Client(token='')
        with self.assertRaises(ValueError):
            self.api.events('1'*32,after=-1)


if __name__=='__main__':
    unittest.main()
