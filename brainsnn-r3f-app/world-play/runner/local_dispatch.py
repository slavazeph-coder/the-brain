"""Operator-only local review and Nav2 dispatch. The HTTP server never imports this module."""
import argparse
import json
import os
import re
import sqlite3
import sys
import tempfile
from pathlib import Path

from edge_jobs import Inbox, Problem, JOB_ID
import runner


def export(store,job,path):
    data,digest=store.staged_data(job)
    fd=os.open(path,os.O_CREAT|os.O_EXCL|os.O_WRONLY|os.O_NOFOLLOW,0o600)
    with os.fdopen(fd,'wb') as f:
        f.write(data)
    return digest


def launch(store,job,robot,site,review):
    with store.lock('operator.lock'):
        data,digest=store.staged_data(job,claim=True)
        stop=store.stop_path(job)
        state='failed'
        reason='Operator dispatch refused or interrupted. Check local runner logs and verify physical stop.'
        events=[]
        causes=[]

        def report(event,**fields):
            if event=='action_cancel':
                events.append(fields.get('terminal_state_confirmed') is True and fields.get('action_cancelled') is True)
            if event=='runner_stop':
                causes.append(fields)
            store.append(job,event,**fields)
            runner.log(event,**fields)

        try:
            with tempfile.TemporaryDirectory(dir=store.root) as tmp:
                mission=Path(tmp)/'mission.json'
                mission.write_bytes(data)
                result=runner.main([str(mission),'--live','--robot',robot,'--site',site,
                                    '--review',str(review),'--stop-file',str(stop)],
                                   report=report,expected_digest=digest)
            if result==0:
                state,reason='completed',None
            elif events==[True] and len(causes)==1 and causes[0].get('operator') is True and os.path.lexists(stop):
                state,reason='cancelled','Action terminated. Independently verify physical stop.'
            elif causes:
                reason=causes[-1]['reason']+' Independently verify physical stop.'
            return result
        finally:
            store.finish(job,state,reason)


def main():
    parser=argparse.ArgumentParser(description=__doc__,allow_abbrev=False)
    parser.add_argument('job_id')
    options=parser.add_mutually_exclusive_group(required=True)
    options.add_argument('--export',type=Path,help='Create a new private file for independent review')
    options.add_argument('--live',action='store_true',help='Use commissioned Nav2 and an independent interlock')
    parser.add_argument('--review',type=Path)
    parser.add_argument('--robot')
    parser.add_argument('--site')
    args=parser.parse_args()
    if not re.fullmatch(JOB_ID,args.job_id):
        parser.error('Invalid job identifier')
    try:
        store=Inbox(timeout=.18)
        if args.export:
            if args.review or args.robot or args.site:
                parser.error('Export does not accept dispatch flags')
            digest=export(store,args.job_id,args.export)
            print(json.dumps({'job':args.job_id,'sha256':digest,'motionAuthorized':False}))
            return 0
        if not all((args.review,args.robot,args.site)):
            parser.error('Live execution requires review, robot and site')
        if not args.review.is_absolute():
            parser.error('Use an absolute path to the protected local review')
        return launch(store,args.job_id,args.robot,args.site,args.review)
    except (Problem,OSError,ValueError,sqlite3.Error) as exc:
        print(str(exc),file=sys.stderr)
        return 2


if __name__=='__main__':
    sys.exit(main())
