# Break a goal into reviewable assignments

Use a source checkout and an existing room. The optional draft command needs a trusted Git
checkout and a signed-in Codex CLI. Run it from the project you intend to plan. It can incur
provider charges. Use a public-safe goal file with the goal, actor names and responsibilities.

```sh
node tools/planner/plan.mjs draft /path/to/goal.txt
node tools/planner/plan.mjs inspect /path/to/plan.json
node tools/planner/plan.mjs send /path/to/plan.json api-v1
```

Draft prints proposed JSON only. Inspect it, or create a plan manually. Save it outside Git.
Choose unique IDs for this run. Set the exact local room binding before inspecting or sending.
All members can read task text. Do not include secrets, local paths or private history.

```json
{
  "serverUrl":"http://127.0.0.1:8787",
  "roomId":"00000000000000000000000000000000",
  "actor":"amy",
  "base":"1111111111111111111111111111111111111111",
  "tasks":[
    {"id":"api-v1","to":"ben","work":"Add a health endpoint","accept":"GET returns 200","needs":[]},
    {"id":"review-v1","to":"lee","work":"Review the response","accept":"Contract passes","needs":["api-v1"]}
  ],
  "approved":{}
}
```

Send one ready task at a time. Review its evidence independently. If the final reply has
sequence 9, add `"api-v1":9` to the local approved object and inspect again.
Never approve a sequence based solely on a success message. Reconcile retained room
history before retrying. Completed tasks can age out of the relay. Marked-but-missing
tasks block progress. Archive the plan and results locally. This command does not
watch for changes, automatically replan or grant permissions.

The draft process receives HOME and PATH. Use a CLI signed in under the default home.
Malformed model output stops the command. No assignment is sent during drafting.
A previously sent task with no recorded approval may look ready again if it leaves
room history. Check your own dispatch records before sending it again.
