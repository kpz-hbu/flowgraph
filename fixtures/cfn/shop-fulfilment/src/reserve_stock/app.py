import json
import os

import boto3

kinesis = boto3.client("kinesis")
STREAM = os.environ["STOCK_STREAM"]


def handler(event, context):
    payload = event.get("Payload", event)
    kinesis.put_record(StreamName=STREAM, PartitionKey=payload["order_id"], Data=json.dumps(payload).encode())
    return {"reserved": True, **payload}
