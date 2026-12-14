"""Run a game export through the local offline API and print a telemetry stream."""
from brainsnn import Client
from pathlib import Path
from secrets import token_hex
import argparse
import json


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('mission',nargs='?',default=str(Path(__file__).with_name('sample.json')))
    parser.add_argument('--port',type=int,default=8765)
    parser.add_argument('--key',default=token_hex(16))
    parser.add_argument('--trace',type=Path,help='Save a new read-only game trace')
    args=parser.parse_args()
    api=Client(port=args.port)
    data=Path(args.mission).read_bytes()
    checked=api.validate(data)
    print(json.dumps(checked))
    print('Replay key',args.key,flush=True)
    job=api.replay(data,key=args.key)
    print(json.dumps(job))
    end=api.wait(job['id'])
    cursor=0
    while cursor<end['last_seq']:
        page=api.events(job['id'],after=cursor,history=True)
        if page['truncated']:
            print('Older events have rolled off the local buffer.')
        for event in page['events']:
            print(json.dumps(event))
        cursor=page['next']
    if args.trace:
        from run_trace import capture, save
        save(args.trace, capture(api,job['id'],data))
    if end['status']!='completed':
        raise SystemExit(end['error'] or end['status'])
