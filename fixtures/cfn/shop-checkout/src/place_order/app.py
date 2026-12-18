"""Creates an order. Fixture handler: read by flowgraph code-refs, never run."""
import json
import os
import uuid

import boto3

dynamodb = boto3.resource("dynamodb")
orders = dynamodb.Table(os.environ["ORDERS_TABLE"])
CUSTOMERS = os.environ.get("CUSTOMERS_TABLE")
client = boto3.client("dynamodb")


def handler(event, context):
    body = json.loads(event["body"])
    customer = client.get_item(
        TableName=CUSTOMERS,
        Key={"CustomerId": {"S": body["customer_id"]}},
    )
    if "Item" not in customer:
        return {"statusCode": 404}
    order_id = str(uuid.uuid4())
    orders.put_item(Item={"OrderId": order_id, "Status": "new", **body})  # INSERT starts the router
    return {"statusCode": 201, "body": json.dumps({"order_id": order_id})}
