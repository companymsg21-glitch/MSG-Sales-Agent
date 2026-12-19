import unittest,tempfile,json
from pathlib import Path
from saathi.config import Config
from saathi.db import DB,now
from saathi.discovery import osm_rows
from saathi.qualification import assess,bant
from saathi.pipeline import cycle,qualify
from saathi.messaging import draft,dispatch,auto_approve_templates,schedule_followups,eligible
from saathi.replies import classify,record
from saathi.report import metrics,report,export
from saathi.router import Router

class AgentTests(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.path=Path(self.temp.name);self.db=DB(self.path/"test.sqlite")
        self.c=Config({"LIVE_SEND":"true","CAMPAIGN_APPROVED":"true","AUTO_SEND":"true",
          "ALLOW_CLOUD_AI":"false","LLM_PROVIDER":"rules","IMAP_HOST":"","DAILY_SEND_CAP":"3",
          "AUTO_REPLY_INTERESTED":"false","TARGET_QUALIFIED_PER_HOUR":"10"})
        self.sent=[]
    def tearDown(self):
        self.db.close();self.temp.cleanup()
    def lead(self,name="Synthetic example",email="test@example.invalid",demo=False):
        row={"company":name,"city":"Example city","category":"salon","source_url":"https://example.invalid/source",
             "signal":"website_issue_verified","evidence":"TEST ONLY: issue observed","email":email,"phone":"+10000000000"}
        return self.db.add(row,demo=demo)[0]
    def get(self,id):return self.db.one("SELECT * FROM leads WHERE id=?",(id,))
    def send(self,c,to,subject,body):
        self.sent.append(to);return "stub-accepted"
    def optin(self,id):
        self.db.consent(id,"email","TEST ONLY explicit consent via form 2026-12-19")
    def test_dedup(self):
        self.assertEqual(self.lead(),self.lead())
        self.assertEqual(len(self.db.rows("SELECT * FROM leads")),1)
    def test_enrichment_after_discovery(self):
        id=self.db.add({"company":"Example","city":"City","category":"salon","source_url":"https://example.invalid",
          "signal":"website_unlisted","evidence":"Listing omission only"})[0]
        qualify(self.db);draft(self.db,self.c,None,self.get(id))
        same,created=self.db.add({"company":"Example","city":"City","email":"business@example.invalid"})
        self.assertEqual(id,same);self.assertFalse(created)
        self.assertEqual(self.get(id)["email"],"business@example.invalid")
        self.assertEqual(self.db.one("SELECT status FROM messages")["status"],"cancelled")
    def test_osm_missing_website_not_claim(self):
        rows=osm_rows({"elements":[{"type":"node","id":1,"tags":{"name":"Example","shop":"hairdresser"}}]})
        self.assertEqual(rows[0]["signal"],"website_unlisted")
        self.assertIn("unknown",rows[0]["evidence"])
    def test_qualification(self):
        id=self.lead();self.assertEqual(qualify(self.db),1)
        self.assertGreaterEqual(self.get(id)["score"],60)
        self.assertEqual(qualify(self.db),0)
    def test_free_pipeline_and_hourly_metric(self):
        for i in range(10): self.lead(str(i),f"demo{i}@example.invalid")
        r=cycle(self.db,self.c,discover=False,live=False)
        self.assertEqual(r["qualified_new_real"],10)
        self.assertEqual(r["drafted"],10)
        self.assertEqual(r["sent_accepted"],0)
        self.assertEqual(metrics(self.db,self.c)["qualified_last_hour"],10)
    def test_candidate_metric_real_only(self):
        self.lead("Real source fixture")
        self.lead("Synthetic source fixture",demo=True)
        self.assertEqual(metrics(self.db,self.c)["candidates_added_last_hour"],1)
        self.assertEqual(metrics(self.db,self.c)["candidate_hourly_goal"],1000)
    def test_demo_never_counted_or_contactable(self):
        id=self.lead(demo=True)
        self.assertFalse(eligible(self.db,self.get(id),"email")[0])
        with self.assertRaises(ValueError): self.optin(id)
        qualify(self.db)
        self.assertEqual(metrics(self.db,self.c)["qualified_last_hour"],0)
    def test_no_consent_no_send(self):
        id=self.lead();draft(self.db,self.c,None,self.get(id))
        self.assertEqual(dispatch(self.db,self.c,live=True,smtp=self.send),0)
        self.assertEqual(self.sent,[])
    def test_live_flags(self):
        id=self.lead();self.optin(id);draft(self.db,self.c,None,self.get(id))
        self.assertEqual(dispatch(self.db,self.c,live=False,smtp=self.send),0)
        self.assertEqual(dispatch(self.db,self.c,live=True,smtp=self.send),1)
        self.assertEqual(dispatch(self.db,self.c,live=True,smtp=self.send),0)
    def test_daily_cap(self):
        for i in range(5):
            id=self.lead(str(i),f"business{i}@example.invalid");self.optin(id)
            draft(self.db,self.c,None,self.get(id))
        self.assertEqual(dispatch(self.db,self.c,live=True,smtp=self.send),3)
        self.assertEqual(dispatch(self.db,self.c,live=True,smtp=self.send),0)
    def test_duplicate_contact_no_double_outreach(self):
        for n in ("A","B"):
            id=self.lead(n);self.optin(id);draft(self.db,self.c,None,self.get(id))
        self.assertEqual(dispatch(self.db,self.c,live=True,smtp=self.send),1)
    def test_optout_stops_related_contact(self):
        id=self.lead("A");id2=self.lead("B")
        self.optin(id);self.optin(id2);draft(self.db,self.c,None,self.get(id2))
        self.db.stop(id)
        self.assertEqual(dispatch(self.db,self.c,live=True,smtp=self.send),0)
        self.assertFalse(eligible(self.db,self.get(id2),"email")[0])
    def test_reply_classification(self):
        self.assertEqual(classify("STOP"),"opt_out")
        self.assertEqual(classify("How much is the price?"),"quote_review")
        self.assertEqual(classify("Yes, I am interested"),"interested")
        self.assertEqual(classify("maybe next week"),"later")
    def test_inbound_ref_no_duplicate(self):
        id=self.lead();self.optin(id)
        self.assertTrue(record(self.db,self.c,id,"email","Yes interested","reply1"))
        self.assertFalse(record(self.db,self.c,id,"email","Yes interested","reply1"))
        self.assertEqual(self.get(id)["stage"],"interested")
        self.assertEqual(self.db.one("SELECT status FROM messages WHERE kind='response'")["status"],"draft")
    def test_consent_after_draft(self):
        id=self.lead();self.assertTrue(draft(self.db,self.c,None,self.get(id)))
        self.optin(id);self.assertEqual(auto_approve_templates(self.db,self.c),1)
        self.assertEqual(dispatch(self.db,self.c,True,smtp=self.send),1)
    def test_uncertain_send_no_retry(self):
        id=self.lead();self.optin(id);draft(self.db,self.c,None,self.get(id))
        def failure(*args):raise TimeoutError()
        self.assertEqual(dispatch(self.db,self.c,True,smtp=failure),0)
        self.assertEqual(self.db.one("SELECT status FROM messages")["status"],"uncertain")
        self.assertEqual(dispatch(self.db,self.c,True,smtp=self.send),0)
    def test_followup_once(self):
        id=self.lead();self.optin(id);draft(self.db,self.c,None,self.get(id))
        dispatch(self.db,self.c,True,smtp=self.send)
        with self.db.tx() as c:c.execute("UPDATE messages SET sent_at='2020-01-01T00:00:00+00:00'")
        self.assertEqual(schedule_followups(self.db,self.c),1)
        self.assertEqual(schedule_followups(self.db,self.c),0)
    def multi_config(self):
        path=self.path/"profiles.json"
        path.write_text(json.dumps([
            {"id":"sales","channel":"email","prefix":"SALES","purpose":"sales"},
            {"id":"partners","channel":"email","prefix":"PARTNERS","purpose":"partners"}]))
        return Config({**self.c.values,"MULTI_SENDER":"true","SENDER_PROFILES_PATH":str(path),
            "SALES_SMTP_USER":"sales@example.invalid","PARTNERS_SMTP_USER":"partners@example.invalid",
            "SMTP_PASSWORD":"primary-should-not-leak"})
    def test_multi_sender_explicit_routes_and_global_cap(self):
        c=self.multi_config();router=Router(c)
        a=self.lead("A","a@example.invalid");self.optin(a);draft(self.db,c,None,self.get(a))
        b=self.lead("B","b@example.invalid");self.optin(b);draft(self.db,c,None,self.get(b))
        self.assertEqual(dispatch(self.db,c,True,smtp=self.send),0)
        router.assign(self.db,a,"email","sales");router.assign(self.db,b,"email","partners")
        seen=[]
        def send(profile,to,subject,body):
            seen.append(profile.get("SMTP_USER"))
            self.assertNotEqual(profile.get("SMTP_PASSWORD"),"primary-should-not-leak")
            return "stub"
        self.assertEqual(dispatch(self.db,c,True,smtp=send),2)
        self.assertEqual(seen,["sales@example.invalid","partners@example.invalid"])
        with self.assertRaises(ValueError):router.assign(self.db,a,"email","partners")
    def test_multi_sender_cap_shared(self):
        c=self.multi_config();router=Router(c)
        for i in range(5):
            lead=self.lead(str(i),f"test{i}@example.invalid");self.optin(lead);draft(self.db,c,None,self.get(lead))
            router.assign(self.db,lead,"email","sales" if i%2 else "partners")
        self.assertEqual(dispatch(self.db,c,True,smtp=self.send),3)
        self.assertEqual(dispatch(self.db,c,True,smtp=self.send),0)
    def test_category_routing_unique_only(self):
        c=self.multi_config();p=Path(c.get("SENDER_PROFILES_PATH"))
        profiles=json.loads(p.read_text());profiles[0]["categories"]=["salon"];profiles[1]["categories"]=["agency"]
        p.write_text(json.dumps(profiles))
        c=Config({**c.values,"AUTO_ASSIGN_ROUTES":"true"})
        id=self.lead("AUTO","auto@example.invalid");self.optin(id);draft(self.db,c,None,self.get(id))
        self.assertEqual(dispatch(self.db,c,True,smtp=self.send),1)
        self.assertEqual(self.db.one("SELECT profile FROM routes WHERE lead_id=?",(id,))["profile"],"sales")
        profiles[1]["categories"]=["salon"];p.write_text(json.dumps(profiles))
        second=self.lead("AMBIGUOUS","second@example.invalid");self.optin(second);draft(self.db,c,None,self.get(second))
        self.assertEqual(dispatch(self.db,c,True,smtp=self.send),0)
    def test_report_escapes_and_export(self):
        self.lead("<script>alert(1)</script>")
        path=report(self.db,self.c,self.path/"r.html")
        self.assertIn("&lt;script&gt;",path.read_text())
        self.assertNotIn("<script>alert",path.read_text())
        self.assertTrue(export(self.db,self.path/"out.csv").exists())

if __name__=="__main__":unittest.main()
