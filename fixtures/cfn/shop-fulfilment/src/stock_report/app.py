import base64
import json


def handler(event, context):
    total = 0
    for record in event["Records"]:
        total += len(json.loads(base64.b64decode(record["kinesis"]["data"])))
    print(json.dumps({"reserved_items": total}))
