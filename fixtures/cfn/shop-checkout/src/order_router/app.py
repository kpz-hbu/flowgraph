import json
import os

import boto3

sqs = boto3.client("sqs")
QUEUE_URL = os.environ["PAYMENT_QUEUE_URL"]


def handler(event, context):
    for record in event["Records"]:
        order = record["dynamodb"]["NewImage"]
        sqs.send_message(
            QueueUrl=QUEUE_URL,
            MessageBody=json.dumps({"order_id": order["OrderId"]["S"]}),
        )
