"""Generate docs/ClientSphere.postman_collection.json from docs/openapi.yaml and validate the spec.
Run: python scripts/gen_postman.py   (needs PyYAML: pip install pyyaml)"""
import json
import pathlib
import sys

import yaml

root = pathlib.Path(__file__).resolve().parent.parent
spec = yaml.safe_load((root / "docs" / "openapi.yaml").read_text(encoding="utf8"))
assert spec["openapi"].startswith("3.0"), "unexpected OpenAPI version"
items, ops = [], 0
for path, methods in spec["paths"].items():
    for method, op in methods.items():
        if method not in ("get", "post", "patch", "delete", "put"):
            continue
        ops += 1
        assert "responses" in op, f"{method} {path} has no responses"
        auth = {} if op.get("security") == [] else {"auth": {"type": "bearer", "bearer": [{"key": "token", "value": "{{accessToken}}", "type": "string"}]}}
        url = "{{baseUrl}}" + path.replace("{", ":").replace("}", "")
        items.append({"name": f"{method.upper()} {path} - {op.get('summary', '')}", "request": {
            "method": method.upper(), **auth, "header": [{"key": "content-type", "value": "application/json"}],
            "url": {"raw": url, "host": ["{{baseUrl}}"], "path": [p for p in path.replace("{", ":").replace("}", "").split("/") if p]},
            **({"body": {"mode": "raw", "raw": "{}"}} if method in ("post", "patch", "put") else {})}})
col = {"info": {"name": "ClientSphere API", "schema": "https://schema.getpostman.com/json/collection/v2.1.0/collection.json"},
       "variable": [{"key": "baseUrl", "value": "http://localhost:4006"}, {"key": "accessToken", "value": ""}], "item": items}
(root / "docs" / "ClientSphere.postman_collection.json").write_text(json.dumps(col, indent=1), encoding="utf8")
print(f"openapi ok: {len(spec['paths'])} paths, {ops} operations; postman items: {len(items)}")
sys.exit(0)
