// Builds icons/aws/icons.json from aws-icons (MIT): the bundled AWS pack.
// Resource icons are recoloured white on #7d8998, as in the reference page.
// Run: node scripts/build-icons.ts
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const dir = root + 'node_modules/aws-icons/icons/';
const pack: Record<string, [string, string]> = {
  lambda: ['architecture-service/AWSLambda', 'AWS Lambda'],
  sfn: ['architecture-service/AWSStepFunctions', 'AWS Step Functions'],
  sqs: ['architecture-service/AmazonSimpleQueueService', 'Amazon SQS'],
  sns: ['architecture-service/AmazonSimpleNotificationService', 'Amazon SNS'],
  eb: ['architecture-service/AmazonEventBridge', 'Amazon EventBridge'],
  ddb: ['architecture-service/AmazonDynamoDB', 'Amazon DynamoDB'],
  s3: ['architecture-service/AmazonSimpleStorageService', 'Amazon S3'],
  apigw: ['architecture-service/AmazonAPIGateway', 'Amazon API Gateway'],
  aurora: ['architecture-service/AmazonAurora', 'Amazon Aurora'],
  rds: ['architecture-service/AmazonRDS', 'Amazon RDS'],
  ses: ['architecture-service/AmazonSimpleEmailService', 'Amazon SES'],
  sftp: ['architecture-service/AWSTransferFamily', 'AWS Transfer Family'],
  lake: ['architecture-service/AWSLakeFormation', 'AWS Lake Formation'],
  kinesis: ['architecture-service/AmazonKinesisDataStreams', 'Amazon Kinesis Data Streams'],
  firehose: ['architecture-service/AmazonDataFirehose', 'Amazon Data Firehose'],
  appsync: ['architecture-service/AWSAppSync', 'AWS AppSync'],
  cognito: ['architecture-service/AmazonCognito', 'Amazon Cognito'],
  client: ['resource/Client', 'Client'],
  ext: ['resource/Internet', 'External service'],
  chat: ['resource/Chat', 'Chat'],
  user: ['resource/User', 'User'],
  server: ['resource/Server', 'Server'],
};

const out: Record<string, { viewBox: string; body: string; title: string }> = {};
for (const [id, [file, title]] of Object.entries(pack)) {
  let svg: string;
  try { svg = readFileSync(dir + file + '.svg', 'utf8'); } catch { console.warn('missing', file); continue; }
  const viewBox = /viewBox="([^"]+)"/.exec(svg)![1]!;
  let body = svg.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '').replace(/<title>[\s\S]*?<\/title>/g, '');
  if (file.startsWith('resource/')) {
    const [, , w, h] = viewBox.split(' ');
    body = `<rect width="${w}" height="${h}" fill="#7d8998"/>` + body.replace(/fill="#232f3d"/g, 'fill="#fff"');
  }
  out[id] = { viewBox, body, title };
}
mkdirSync(root + 'icons/aws', { recursive: true });
writeFileSync(root + 'icons/aws/icons.json', JSON.stringify(out, null, 1) + '\n');
writeFileSync(root + 'icons/aws/LICENSE', readFileSync(root + 'node_modules/aws-icons/LICENSE', 'utf8'));
console.log(Object.keys(out).length, 'icons');
