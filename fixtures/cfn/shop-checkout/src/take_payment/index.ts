// Takes a payment for each queued order. Fixture handler: read by flowgraph code-refs, never run.
import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import type { SQSEvent } from 'aws-lambda';

const events = new EventBridgeClient({});
const doc = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const { BUS_NAME } = process.env;
const TABLE = process.env.ORDERS_TABLE!;

export async function handler(event: SQSEvent) {
  for (const r of event.Records) {
    const { order_id } = JSON.parse(r.body);
    await doc.send(new UpdateCommand({ TableName: TABLE, Key: { OrderId: order_id }, UpdateExpression: 'SET #s = :paid', ExpressionAttributeNames: { '#s': 'Status' }, ExpressionAttributeValues: { ':paid': 'paid' } }));
    await events.send(new PutEventsCommand({
      Entries: [{ EventBusName: BUS_NAME, Source: 'shop.payment', DetailType: 'PaymentTaken', Detail: JSON.stringify({ order_id }) }],
    }));
  }
}
