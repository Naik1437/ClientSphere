#!/usr/bin/env bash
# Reproduces the five A15 incidents against the running stack. Run BEFORE and AFTER fixes; prints one line per incident.
# Usage: bash scripts/repro_incidents.sh   (reads .env for SEED_PASSWORD/POSTGRES_*)
set -u
cd "$(dirname "$0")/.."; set -a; . ./.env; set +a
A=localhost:4006/api/v1
login() { curl -s -X POST $A/auth/login -H 'content-type: application/json' -d "{\"org\":\"acme\",\"email\":\"$1@acme.example\",\"password\":\"$SEED_PASSWORD\"}"; }
tok() { login "$1" | sed 's/.*"accessToken":"\([^"]*\)".*/\1/'; }
uid() { login "$1" | sed 's/.*"user":{"id":"\([^"]*\)".*/\1/'; }
psqlc() { docker compose exec -T postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -tAc "$1"; }
S=$RANDOM
MG=$(tok manager); RP=$(tok rep); AD=$(tok admin); R2=$(uid rep2)
H() { echo "-H authorization:Bearer\ $1"; }

# 1. duplicate import: rows WITHOUT email re-imported under a new idempotency key
CSV="name\nNoEmail Person $S\n"
for k in 1 2; do curl -s -X POST $A/imports/commit -H "authorization: Bearer $RP" -H 'content-type: application/json' -d "{\"entity\":\"leads\",\"csv\":\"$CSV\",\"idempotencyKey\":\"repro-$S-$k\"}" >/dev/null; done
echo "INC1 duplicate-import: rows named 'NoEmail Person $S' = $(psqlc "select count(*) from \"Lead\" where name='NoEmail Person $S'") (expected 1)"

# 2. wrong lead assignment: manager assigns lead to rep2 (team Other); teamId should follow the owner
L=$(curl -s -X POST $A/leads -H "authorization: Bearer $MG" -H 'content-type: application/json' -d "{\"name\":\"Assigned $S\",\"ownerId\":\"$R2\"}")
echo "INC2 wrong-assignment: lead.teamId==owner.teamId? $(psqlc "select l.\"teamId\"=u.\"teamId\" from \"Lead\" l join \"User\" u on u.id=l.\"ownerId\" where l.name='Assigned $S'") (expected t)"

# 3. failed automation: lead.created -> create_task
RID=$(curl -s -X POST $A/automation/rules -H "authorization: Bearer $AD" -H 'content-type: application/json' -d "{\"name\":\"lead task $S\",\"trigger\":\"lead.created\",\"action\":{\"type\":\"create_task\",\"title\":\"Call new lead $S\"}}" | sed 's/.*"id":"\([^"]*\)".*/\1/')
curl -s -X POST $A/leads -H "authorization: Bearer $RP" -H 'content-type: application/json' -d "{\"name\":\"Auto lead $S\"}" >/dev/null; sleep 4
echo "INC3 failed-automation: run statuses = $(psqlc "select string_agg(status,',') from \"AutomationRun\" where \"ruleId\"='$RID'") (expected DONE)"
curl -s -X PATCH $A/automation/rules/$RID -H "authorization: Bearer $AD" -H 'content-type: application/json' -d '{"enabled":false}' >/dev/null

# 4/5. inaccurate forecast + slow reporting: 1100 extra open opportunities
ORG=$(psqlc "select \"orgId\" from \"User\" where email='rep@acme.example'"); REP=$(psqlc "select id from \"User\" where email='rep@acme.example'"); TEAM=$(psqlc "select \"teamId\" from \"User\" where email='rep@acme.example'")
PIPE=$(psqlc "select id from \"Pipeline\" where \"orgId\"='$ORG'"); ST=$(psqlc "select id from \"Stage\" where \"pipelineId\"='$PIPE' and name='Prospecting'")
psqlc "delete from \"Opportunity\" where title like 'BULK-%' and \"orgId\"='$ORG'" >/dev/null
BEFORE=$(curl -s $A/dashboard -H "authorization: Bearer $AD" | sed 's/.*"open_count":\([0-9]*\).*/\1/')
psqlc "insert into \"Opportunity\"(id,\"orgId\",\"ownerId\",\"teamId\",\"pipelineId\",\"stageId\",title,amount,\"updatedAt\") select gen_random_uuid(),'$ORG','$REP','$TEAM','$PIPE','$ST','BULK-'||g,100,now() from generate_series(1,1100) g" >/dev/null
TRUE=$(psqlc "select count(*) from \"Opportunity\" o join \"Stage\" s on s.id=o.\"stageId\" where o.\"orgId\"='$ORG' and not s.\"isWon\" and not s.\"isLost\"")
T0=$(date +%s%N); OC=$(curl -s $A/dashboard -H "authorization: Bearer $AD" | sed 's/.*"open_count":\([0-9]*\).*/\1/'); MS=$(( ($(date +%s%N)-T0)/1000000 ))
echo "INC4 inaccurate-forecast: dashboard open_count=$OC vs real open=$TRUE (before bulk: $BEFORE)"
echo "INC5 slow-reporting: dashboard latency with ~1100 opps = ${MS} ms"
psqlc "delete from \"Opportunity\" where title like 'BULK-%' and \"orgId\"='$ORG'" >/dev/null
