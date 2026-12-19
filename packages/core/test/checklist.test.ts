import { test } from "node:test";
import assert from "node:assert/strict";
import {watchChecklist, checklistNudge, noteTool} from "../src/acp/checklistNudge.ts";
test("worker reminders need both thresholds and reset after a checklist",()=>{
  const w=watchChecklist(0);
  for(let i=0;i<9;i++)noteTool(w,"Read",0);
  assert.equal(checklistNudge(w,"Read",300000),null);
  noteTool(w,"Read",299999);
  assert.equal(checklistNudge(w,"Read",299999),null);
  assert.ok(checklistNudge(w,"Read",300000));
  assert.equal(checklistNudge(w,"Read",300001),null);
  noteTool(w,"Read",310000);
  noteTool(w,"mcp__youhaness_worker__update_checklist",320000);
  assert.deepEqual(w,watchChecklist(320000));
});
