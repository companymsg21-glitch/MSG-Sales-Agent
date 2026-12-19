"""Synthetic throughput test. Uses isolated temp storage; never sends or calls cloud APIs."""
import argparse
import tempfile
import time
from pathlib import Path
from saathi.config import Config
from saathi.db import DB
from saathi.pipeline import cycle
from saathi.report import metrics
import json

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--count",type=int,default=1000,choices=range(1,1001),metavar="1..1000")
    args=parser.parse_args()
    with tempfile.TemporaryDirectory() as tmp:
        db=DB(Path(tmp)/"bench.sqlite3")
        cfg=Config({
            "MAX_BATCH":str(args.count),"LLM_PROVIDER":"rules","ALLOW_CLOUD_AI":"false",
            "IMAP_HOST":"","WEBSITE_AUDIT":"false","LIVE_SEND":"false","AUTO_SEND":"false",
            "CAMPAIGN_APPROVED":"false"})
        start=time.perf_counter()
        try:
            for i in range(args.count):
                db.add({"company":f"SYNTHETIC {i:04}","city":"Example city","category":"salon",
                   "source_url":f"https://example.invalid/{i}","signal":"website_issue_verified",
                   "evidence":"SYNTHETIC ONLY; nothing observed in real world"},demo=True)
            result=cycle(db,cfg,discover=False,live=False,demo=True)
            seconds=time.perf_counter()-start
            output={"data":"SYNTHETIC ONLY","candidate_records":args.count,
                "qualified_demo":db.one("SELECT COUNT(*) n FROM leads WHERE stage='qualified' AND demo=1")["n"],
                "drafts":result["drafted"],"duration_seconds":round(seconds,3),
                "real_messages_sent":result["sent_accepted"],"real_qualified":metrics(db,cfg)["qualified_last_hour"],
                "scope":"Local import + dedup + deterministic scoring + template draft only; no remote discovery or LLM."}
            try:
                import resource
                output["peak_process_rss_kib_linux"]=resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
            except ImportError:pass
            print(json.dumps(output,indent=2))
        finally:db.close()
if __name__=="__main__":main()
