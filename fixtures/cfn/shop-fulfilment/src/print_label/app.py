import json
import os

import boto3

s3 = boto3.resource("s3")
bucket = s3.Bucket(os.environ["LABELS_BUCKET"])


def handler(event, context):
    for record in event["Records"]:
        order = json.loads(record["body"])
        bucket.put_object(Key=f"labels/{order['order_id']}.pdf", Body=b"%PDF-1.7 fixture")
