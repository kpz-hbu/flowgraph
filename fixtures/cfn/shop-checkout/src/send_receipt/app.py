import json
import os

import boto3

s3 = boto3.client("s3")


def handler(event, context):
    order_id = event["detail"]["order_id"]
    s3.put_object(Bucket=os.environ["RECEIPTS_BUCKET"], Key=f"receipts/{order_id}.json", Body=json.dumps(event["detail"]))
