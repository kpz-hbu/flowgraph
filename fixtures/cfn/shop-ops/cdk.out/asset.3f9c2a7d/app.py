import os

import boto3

table = boto3.resource("dynamodb").Table(os.environ["ORDERS_TABLE"])


def handler(event, context):
    stuck = table.scan(FilterExpression="#s = :new", ExpressionAttributeNames={"#s": "Status"}, ExpressionAttributeValues={":new": "new"})
    for item in stuck.get("Items", []):
        table.update_item(Key={"OrderId": item["OrderId"]}, UpdateExpression="SET #s = :new", ExpressionAttributeNames={"#s": "Status"}, ExpressionAttributeValues={":new": "new"})
