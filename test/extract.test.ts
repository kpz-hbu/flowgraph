// Extractor tools: spec acceptance criterion 5 (parsers), plus scan, resources, access, code-refs, sfn, merge,
// coverage and diff. The tools run as the CLI an agent calls, on the fixture repositories under fixtures/cfn/.
import { beforeAll, describe, expect, it } from 'vitest';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { parse, stringify } from 'yaml';
import { catalogue } from '@flowgraph/extract';
import { cli, root } from './helpers.ts';

const tmp = root + 'test/.tmp/extract/';
beforeAll(() => { rmSync(tmp, { recursive: true, force: true }); mkdirSync(tmp, { recursive: true }); });

interface End { id: string; name: string; type: string | null; logical_id?: string; key?: string; external?: boolean }
interface Link { from: End; to: End; kind: string; label?: string; source: string; attrs?: Record<string, string[]>; evidence: { path: string; line: number; source: string; quote: string }[]; edge: { from: string; to: string; confidence: string } }

const run = (args: string[]) => {
  const r = cli(args);
  if (r.code !== 0 && r.code !== 1) throw new Error(`${args.join(' ')} exited ${r.code}: ${r.stderr}`);
  return { ...r, data: r.stdout ? JSON.parse(r.stdout) : null };
};
const tool = (cmd: string, file: string, repo: string, extra: string[] = []) => run([cmd, `fixtures/cfn/${repo}/${file}`, '--root', `fixtures/cfn/${repo}`, ...extra]).data;
const linksOf = (repo: string, file: string) => tool('links', file, repo).links as Link[];
const find = (ls: Link[], from: string, to: string, kind?: string) => ls.find(l => l.from.id === from && l.to.id === to && (!kind || l.kind === kind));
/** The template line a link cites, to check that evidence points at the construct that states it. */
const quoteLine = (repo: string, file: string, line: number) => readFileSync(`${root}fixtures/cfn/${repo}/${file}`, 'utf8').split('\n')[line - 1]!.trim();

describe('criterion 5 · links: every SAM event type', () => {
  let ls: Link[];
  beforeAll(() => { ls = linksOf('parsers', 'template.yaml'); });
  const fn = 'every_event_function';

  it('the catalogue maps all 19 SAM event source types', () => {
    expect(Object.keys(catalogue.sam_events).sort()).toEqual(['AlexaSkill', 'Api', 'CloudWatchEvent', 'CloudWatchLogs', 'Cognito', 'DocumentDB', 'DynamoDB', 'EventBridgeRule', 'HttpApi', 'IoTRule', 'Kinesis', 'MQ', 'MSK', 'S3', 'SNS', 'SQS', 'Schedule', 'ScheduleV2', 'SelfManagedKafka']);
    const seen = new Set(ls.filter(l => l.source.startsWith('sam-event:') && l.to.id === fn).map(l => l.source.slice(10)));
    expect([...seen].sort()).toEqual(Object.keys(catalogue.sam_events).sort());
  });

  it.each([
    ['S3', 'upload_bucket', 's3_event', 's3:ObjectCreated:* · prefix incoming/'],
    ['SNS', 'notice_topic', 'sns_message', 'filter kind=notice'],
    ['SQS', 'work_queue', 'sqs_message', 'batch 5'],
    ['DynamoDB', 'items_table', 'dynamodb_stream', 'stream TRIM_HORIZON'],
    ['Kinesis', 'click_stream', 'kinesis_stream', 'stream LATEST'],
    ['Api', 'public_api', 'api_request', 'GET /items/{id}'],
    ['Api (implicit API)', 'serverless_rest_api', 'api_request', 'GET /health'],
    ['HttpApi (implicit API)', 'serverless_http_api', 'api_request', 'POST /items'],
    ['Schedule', 'every_event_function_nightly', 'schedule', undefined],
    ['ScheduleV2', 'every_event_function_hourly', 'schedule', undefined],
    ['EventBridgeRule', 'items_bus', 'eventbridge_event', 'source=demo.items'],
    ['CloudWatchEvent (default bus)', 'default_event_bus', 'eventbridge_event', 'source=aws.ec2'],
  ])('%s', (_name, from, kind, label) => {
    const l = find(ls, from, fn, kind);
    expect(l, `${from} -> ${fn}`).toBeDefined();
    expect(l!.label).toBe(label);
    if (label === undefined) expect(Object.keys(l!)).not.toContain('label');
    expect(l!.edge.confidence).toBe('declared');
    expect(l!.evidence[0]!.source).toBe('template');
  });

  it('event types without their own kind are invocation_or_api_call from an external node', () => {
    for (const [type, from] of [['CloudWatchLogs', 'log_group_demo_env_app'], ['IoTRule', 'iot_rule_select_from_demo_telemetry'], ['AlexaSkill', 'alexa_skill_amzn1_ask_skill_fixture'],
      ['MSK', 'msk_topics_orders'], ['MQ', 'amazon_mq_queues_jobs'], ['SelfManagedKafka', 'kafka_topics_events'], ['DocumentDB', 'documentdb_collection_shop_reviews']]) {
      const l = find(ls, from!, fn, 'invocation_or_api_call');
      expect(l, type).toBeDefined();
      expect(l!.from.type, type).toBe('external');
      expect(l!.source).toBe('sam-event:' + type);
    }
    // a Cognito trigger names its user pool, which is a template resource
    const cog = find(ls, 'users', fn)!;
    expect(cog.from).toMatchObject({ logical_id: 'Users', type: 'external' });
  });

  it('evidence cites the event in the template', () => {
    const l = find(ls, 'work_queue', fn)!;
    expect(l.evidence[0]).toMatchObject({ repo: 'parsers', path: 'template.yaml', source: 'template' });
    expect(quoteLine('parsers', 'template.yaml', l.evidence[0]!.line)).toBe('QueueMessage:');
    expect(l.evidence[0]!.quote).toBe('QueueMessage:');
  });

  it('a stream event with an on-failure destination, and a schedule with a DLQ', () => {
    expect(find(ls, fn, 'stream_failure_topic', 'failure_to_dlq')!.label).toBe('on failure (stream batch)');
    expect(find(ls, 'every_event_function_hourly', 'schedule_dlq', 'failure_to_dlq')).toBeDefined();
  });

  it('resources lists the implicit APIs SAM creates', () => {
    const r = tool('resources', 'template.yaml', 'parsers').resources as { logical_id: string; implicit?: boolean; node_type: string }[];
    expect(r.filter(x => x.implicit).map(x => [x.logical_id, x.node_type])).toEqual([['ServerlessRestApi', 'api'], ['ServerlessHttpApi', 'api']]);
  });
});

describe('criterion 5 · links: event source mappings, rules, notifications, subscriptions, DLQs, destinations', () => {
  let ff: Link[], ck: Link[], ops: Link[];
  const F = 'infra/fulfilment.template.json';
  beforeAll(() => { ff = linksOf('shop-fulfilment', F); ck = linksOf('shop-checkout', 'template.yaml'); ops = linksOf('shop-ops', 'cdk.out/ShopOpsStack.template.json'); });

  it('event source mappings: Kinesis and SQS, with an on-failure destination', () => {
    expect(find(ff, 'stock_stream', 'stock_report_function', 'kinesis_stream')).toMatchObject({ label: 'stream TRIM_HORIZON', source: 'event-source-mapping' });
    expect(find(ff, 'label_queue', 'print_label_function', 'sqs_message')).toMatchObject({ label: 'batch 5', source: 'event-source-mapping' });
    expect(find(ff, 'stock_report_function', 'stock_report_dlq', 'failure_to_dlq')).toMatchObject({ source: 'on-failure-destination' });
  });

  it('EventBridge rules: a pattern on a bus named by text, a schedule, and a target DLQ', () => {
    const r = find(ff, 'shop_env_bus', 'fulfilment_state_machine', 'eventbridge_event')!;
    expect(r.from).toMatchObject({ key: 'aws:events:event-bus:shop-<env>-bus', external: true });
    expect(r.attrs).toEqual({ source: ['shop.payment'], detail_type: ['PaymentTaken'] });
    expect(find(ff, 'shop_env_bus', 'fulfilment_rule_dlq', 'failure_to_dlq')).toBeDefined();
    // CDK logical ids lose their hash suffix in node ids
    expect(find(ops, 'hourly', 'replay_stuck_orders', 'schedule')!.from.name).toBe('Schedule rate(1 hour)');
  });

  it('S3 notifications: Lambda, queue, topic and EventBridge, with key filters', () => {
    const l = find(ff, 'labels_bucket', 'notify_function', 's3_event')!;
    expect(l.attrs).toEqual({ s3_prefix: ['labels/'], s3_suffix: ['.pdf'] });
    expect(l.label).toBe('s3:ObjectCreated:* · prefix labels/ · suffix .pdf');
    expect(find(ff, 'labels_bucket', 'archive_queue', 's3_event')!.label).toBe('s3:ObjectRemoved:*');
    expect(find(ff, 'labels_bucket', 'shipped_topic', 's3_event')).toBeDefined();
    expect(find(ff, 'labels_bucket', 'default_event_bus', 's3_event')).toBeDefined();
  });

  it('SNS subscriptions: inline and separate, a filter policy, a redrive DLQ, and no copied addresses', () => {
    expect(find(ff, 'shipped_topic', 'archive_queue', 'sns_message')).toBeDefined();
    expect(find(ff, 'shipped_topic', 'notify_function', 'sns_message')!.label).toBe('filter channel=email');
    expect(find(ff, 'shipped_topic', 'notify_dlq', 'failure_to_dlq')).toBeDefined();
    const email = find(ff, 'shipped_topic', 'email_subscriber')!;
    expect(email.to).toMatchObject({ type: 'external', name: 'email subscriber' });
    expect(JSON.stringify(ff)).not.toContain('warehouse@example.com');
  });

  it('DLQs: Lambda DeadLetterConfig, SAM DeadLetterQueue, SQS redrive policy, rule target DLQ', () => {
    expect(find(ff, 'reserve_stock_function', 'reserve_stock_dlq', 'failure_to_dlq')!.source).toBe('dead-letter-queue');
    expect(find(ck, 'place_order_function', 'place_order_dlq', 'failure_to_dlq')!.source).toBe('dead-letter-queue');
    expect(find(ck, 'payment_queue', 'payment_dlq', 'failure_to_dlq')!.label).toBe('after 3 receives');
    expect(find(ck, 'shop_bus', 'receipt_rule_dlq', 'failure_to_dlq')!.source).toBe('rule-target-dlq');
  });

  it('on-failure and on-success destinations of an event invoke config', () => {
    expect(find(ff, 'notify_function', 'notify_failed_dlq', 'failure_to_dlq')!.label).toBe('on failure (async)');
    expect(find(ff, 'notify_function', 'archive_queue', 'sqs_message')!.label).toBe('on success');
  });

  it('queues a DLQ setting points at get the dlq node type', () => {
    const r = tool('resources', F, 'shop-fulfilment').resources as { logical_id: string; node_type: string }[];
    const type = (id: string) => r.find(x => x.logical_id === id)!.node_type;
    expect(['FulfilmentRuleDLQ', 'ReserveStockDLQ', 'StockReportDLQ', 'NotifyDLQ', 'NotifyFailedDLQ'].map(type)).toEqual(Array(5).fill('dlq'));
    expect(type('LabelQueue')).toBe('sqs_queue');
    expect(type('ArchiveQueue')).toBe('sqs_queue');
  });

  it('Step Functions task resources: from DefinitionString with Fn::Sub, and from a DefinitionUri file', () => {
    expect(find(ff, 'fulfilment_state_machine', 'reserve_stock_function', 'invocation_or_api_call')!.label).toBe('task ReserveStock');
    expect(find(ff, 'fulfilment_state_machine', 'label_queue', 'sqs_message')!.label).toBe('task QueueLabel');
    const ddb = find(ff, 'fulfilment_state_machine', 'shop_env_orders', 'data_read_write')!;
    expect(ddb.to).toMatchObject({ key: 'aws:dynamodb:table:shop-<env>-orders', external: true });
    const p = linksOf('parsers', 'template.yaml');
    const sm = 'pipeline_state_machine';
    expect(find(p, sm, 'every_event_function', 'invocation_or_api_call')!.label).toBe('task Work · task Invoke');
    expect(find(p, sm, 'items_table', 'data_read_write')!.evidence[0]).toMatchObject({ path: 'statemachine/pipeline.asl.yaml', line: 15 });
    expect(find(p, sm, 'notice_topic', 'sns_message')).toBeDefined();
    expect(find(p, sm, 'items_bus', 'eventbridge_event')).toBeDefined();
    expect(find(p, sm, 'demo_archive', 'data_read_write')!.to.key).toBe('aws:s3:bucket:demo-archive');
    expect(find(p, 'sweep_schedule', sm, 'schedule')).toBeDefined();
  });

  it('every endpoint the template does not define comes with a node to write, citing the line that names it', () => {
    type Ext = End & { node: { id: string; key: string; resource: object; evidence: { line: number; quote: string }[] } };
    const ext = (repo: string, file: string) => Object.fromEntries((tool('links', file, repo).external as Ext[]).map(e => [e.id, e.node]));
    const ffx = ext('shop-fulfilment', F);
    expect(Object.keys(ffx).sort()).toEqual(['default_event_bus', 'email_subscriber', 'shop_env_bus', 'shop_env_orders']);
    expect(ffx.shop_env_bus).toMatchObject({ key: 'aws:events:event-bus:shop-<env>-bus', resource: { provider: 'aws', type: 'AWS::Events::EventBus', physical_name: 'shop-<env>-bus' } });
    expect(ffx.shop_env_bus!.evidence[0]!.quote).toContain('"EventBusName"');
    expect(ffx.default_event_bus).toMatchObject({ key: 'aws:events:event-bus:default', resource: { type: 'AWS::Events::EventBus', physical_name: 'default' } });
    expect(ffx.email_subscriber).toMatchObject({ type: 'external', key: 'external:email-subscriber:shop-fulfilment-infra-fulfilment', resource: { provider: 'external', type: 'email subscriber' } });
    expect(ffx.email_subscriber!.evidence[0]!.quote).toContain('"Protocol": "email"');
    const opx = ext('shop-ops', 'cdk.out/ShopOpsStack.template.json');
    expect(opx.hourly).toMatchObject({ key: 'external:schedule:ShopOpsStack/HourlyE5F7A3B1', resource: { provider: 'aws', type: 'AWS::Events::Rule', stack: 'ShopOpsStack', logical_id: 'HourlyE5F7A3B1' } });
    expect(opx.hourly!.evidence[0]!.quote).toContain('ScheduleExpression');
    const px = ext('parsers', 'template.yaml');
    // SAM names the rule it generates for a Schedule event <Function><Event>
    expect(px.every_event_function_nightly).toMatchObject({ key: 'external:schedule:parsers/EveryEventFunctionNightly', resource: { type: 'AWS::Events::Rule', logical_id: 'EveryEventFunctionNightly' } });
    expect(px.every_event_function_nightly!.evidence[0]!.quote).toBe('Schedule: cron(0 2 * * ? *)');
    expect(px.every_event_function_hourly!.resource).toMatchObject({ type: 'AWS::Scheduler::Schedule' });
    expect(px.alexa_skill_amzn1_ask_skill_fixture).toMatchObject({ key: 'external:alexaskill:parsers/EveryEventFunction/Skill', resource: { provider: 'external', type: 'SAM event AlexaSkill' } });
    // the state machine's own definition file is the evidence for a bucket its task names
    expect(px.demo_archive).toMatchObject({ key: 'aws:s3:bucket:demo-archive', resource: { type: 'AWS::S3::Bucket' } });
  });

  it('a part written from resources, links and their external nodes passes check', () => {
    const r = tool('resources', F, 'shop-fulfilment');
    const l = tool('links', F, 'shop-fulfilment');
    const g = {
      schema: 'flowgraph/v1', meta: { part: true, extraction: { targets: [{ repo: 'shop-fulfilment', commit: 'c'.repeat(64) }], tools: { flowgraph: '1.0.0' }, coverage: { resources_seen: 0, resources_mapped: 0, gaps: 0 } } },
      types: { ...catalogue.node_types, kinesis_stream: { label: 'Kinesis stream', icon: 'kinesis', color: 't-kinesis', role: 'queue' } }, kinds: catalogue.edge_kinds, groups: [{ id: 'main', title: 'Main' }],
      nodes: [...r.resources.filter((x: { node?: unknown }) => x.node).map((x: { node: { type: string | null } }) => ({ ...x.node, type: x.node.type ?? 'kinesis_stream' })), ...l.external.map((x: { node: object }) => x.node)],
      edges: l.links.map((x: Link) => x.edge),
    };
    writeFileSync(tmp + 'ff-links.part.yaml', stringify(g));
    const c = run(['check', tmp + 'ff-links.part.yaml']);
    expect(c.data.errors).toEqual([]);
    expect(c.code).toBe(0);
  });

  it('reports nothing it cannot resolve as a link', () => {
    for (const [repo, file] of [['shop-checkout', 'template.yaml'], ['shop-fulfilment', F], ['parsers', 'template.yaml']]) expect(tool('links', file!, repo!).gaps).toEqual([]);
  });
});

describe('criterion 5 · short-form intrinsics', () => {
  const names = () => Object.fromEntries((tool('resources', 'template.yaml', 'parsers').resources as { logical_id: string; physical_name: string | null }[]).map(r => [r.logical_id, r.physical_name]));
  it('!Join, !Ref (parameters with and without defaults), !Sub, !Select with !Split, !If, !FindInMap', () => {
    const n = names();
    expect(n.EveryEventFunction).toBe('demo-<env>-every-event');   // !Join [-, [!Ref Prefix, !Ref Stage, …]]; Stage is an environment
    expect(n.UploadBucket).toBe('demo-<env>-uploads-<acct>');       // !Sub with ${AWS::AccountId}
    expect(n.WorkQueue).toBe('work-queue');                         // !Select [0, !Split [',', …]]
    expect(n.ItemsTable).toBe('items-prod');                        // !If takes its first branch
    expect(n.StreamFailureTopic).toBe('demo-stream-failures');
    expect(n.NoticeTopic).toBeNull();                              // generated by CloudFormation
    const sqs = linksOf('parsers', 'template.yaml').find(l => l.from.id === 'work_queue')!;
    expect(sqs.label).toBe('batch 5');                             // !FindInMap [Sizes, dev, batch]
  });
  it('!GetAtt in both forms and !Ref resolve to the resource', () => {
    const ls = linksOf('parsers', 'template.yaml');
    expect(find(ls, 'items_table', 'every_event_function')!.from.logical_id).toBe('ItemsTable');   // !GetAtt ItemsTable.StreamArn
    expect(find(ls, 'upload_bucket', 'every_event_function')!.from.logical_id).toBe('UploadBucket'); // !Ref
  });
  it('the long forms in JSON templates resolve the same way', () => {
    const r = tool('resources', 'infra/fulfilment.template.json', 'shop-fulfilment').resources as { logical_id: string; physical_name: string }[];
    expect(r.find(x => x.logical_id === 'LabelsBucket')!.physical_name).toBe('shop-<env>-labels-<acct>'); // Fn::Join with AWS::AccountId
  });
  it('--env replaces literal environment names, and account ids are never copied', () => {
    const plain = JSON.stringify(tool('access', 'cdk.out/ShopOpsStack.template.json', 'shop-ops'));
    expect(plain).toContain('shop-prod-orders');
    expect(plain).not.toMatch(/123456789012/);
    const env = JSON.stringify(tool('access', 'cdk.out/ShopOpsStack.template.json', 'shop-ops', ['--env', 'prod']));
    expect(env).not.toContain('shop-prod-orders');
    expect(env).toContain('shop-<env>-orders');
  });
});

describe('scan', () => {
  it('lists templates by format, reads cdk.out as CloudFormation, and lists the rest as unsupported with a reason', () => {
    const s = run(['scan', 'fixtures/cfn/shop-ops']).data;
    expect(s.repo).toBe('shop-ops');
    expect(s.files).toEqual([
      { path: 'cdk.out/ShopOpsStack.template.json', format: 'cloudformation', resources: 6, via: 'cdk.out', env_names: ['prod'] },
      { path: 'infra/alerts.tf', format: 'unsupported', tool: 'terraform', reason: 'Terraform is not read by the extractor' },
      { path: 'reports/cdk.json', format: 'unsupported', tool: 'cdk', reason: 'CDK app with no synthesized cdk.out committed; CDK apps are never run' },
    ]);
    expect(run(['scan', 'fixtures/cfn/shop-checkout']).data.files).toEqual([{ path: 'template.yaml', format: 'sam', resources: 14 }]);
    expect(run(['scan', 'fixtures/cfn/parsers']).data.counts).toEqual({ sam: 1, cloudformation: 0, 'state-machine': 1, unsupported: 0 });
  });
  it('lists environment names a template spells inside names, for --env', () => {
    expect(run(['scan', 'fixtures/cfn/shop-ops']).data.env_names).toEqual(['prod']);
    expect(run(['scan', 'fixtures/cfn/shop-checkout']).data.env_names).toEqual([]);
  });
  it('exits non-zero on a path that is not a folder', () => {
    expect(cli(['scan', 'fixtures/cfn/missing']).code).toBe(1);
    expect(cli(['scan']).code).toBe(2);
  });
});

describe('resources', () => {
  it('gives ids, names, keys and the node to write', () => {
    const r = tool('resources', 'template.yaml', 'shop-checkout', ['--commit', 'a'.repeat(40)]);
    expect(r).toMatchObject({ template: 'template.yaml', repo: 'shop-checkout', commit: 'a'.repeat(40), format: 'sam', stack: 'shop-checkout' });
    const orders = r.resources.find((x: { logical_id: string }) => x.logical_id === 'OrdersTable');
    expect(orders.node).toEqual({
      id: 'orders_table', type: 'dynamodb_table', name: 'shop-<env>-orders', key: 'aws:dynamodb:table:shop-<env>-orders',
      resource: { provider: 'aws', type: 'AWS::DynamoDB::Table', stack: 'shop-checkout', logical_id: 'OrdersTable', physical_name: 'shop-<env>-orders' },
      evidence: [{ repo: 'shop-checkout', commit: 'a'.repeat(40), path: 'template.yaml', line: 23, source: 'template', quote: 'OrdersTable:' }],
    });
    expect(r.resources.find((x: { logical_id: string }) => x.logical_id === 'SendReceiptRole')).toMatchObject({ ignored: 'IAM role', node_type: null });
    expect(r.exports).toEqual([
      { name: 'shop-<env>-orders-table', logical_id: 'OrdersTable', key: 'aws:dynamodb:table:shop-<env>-orders', line: 200 },
      { name: 'shop-<env>-bus-name', logical_id: 'ShopBus', key: 'aws:events:event-bus:shop-<env>-bus', line: 204 },
    ]);
  });
  it('a type outside the catalogue has no node type but still a key', () => {
    const r = tool('resources', 'template.yaml', 'shop-returns').resources;
    expect(r.find((x: { logical_id: string }) => x.logical_id === 'ReturnsArchive')).toMatchObject({ node_type: null, key: 'aws:glue:database:shop-returns/ReturnsArchive' });
    const ff = tool('resources', 'infra/fulfilment.template.json', 'shop-fulfilment').resources;
    expect(ff.find((x: { logical_id: string }) => x.logical_id === 'StockStream')).toMatchObject({ node_type: 'kinesis_stream', key: 'aws:kinesis:stream:shop-<env>-stock' });
  });
  it('exits non-zero on a file that is not a template', () => {
    expect(cli(['resources', 'examples/shop-orders.yaml']).code).toBe(1);
  });
});

describe('access', () => {
  it('reads SAM policy templates, inline statements, roles and attached policies', () => {
    const fs = tool('access', 'template.yaml', 'shop-checkout').functions;
    const by = (id: string) => fs.find((f: { id: string }) => f.id === id);
    const po = by('place_order_function');
    expect(po.grants.map((g: { source: string }) => g.source)).toEqual(['policy-template:DynamoDBCrudPolicy', 'policy-template:DynamoDBReadPolicy']);
    expect(po.grants[1].resources[0].end).toMatchObject({ key: 'aws:dynamodb:table:shop-<env>-customers', external: true });
    expect(by('take_payment_function').grants[1]).toMatchObject({ source: 'inline', actions: ['events:PutEvents'] });
    expect(by('send_receipt_function')).toMatchObject({ role: 'SendReceiptRole', grants: [{ source: 'role:SendReceiptRole', actions: ['s3:PutObject'] }] });
    expect(by('send_receipt_function').grants[0].resources[0].end.logical_id).toBe('ReceiptsBucket');
    const ff = tool('access', 'infra/fulfilment.template.json', 'shop-fulfilment').functions;
    expect(ff[0].grants.map((g: { source: string }) => g.source)).toEqual(Array(3).fill('policy:FulfilmentFnPolicy'));
  });
  it('environment variables name resources; Globals are merged; secrets are redacted', () => {
    const po = tool('access', 'template.yaml', 'shop-checkout').functions[0];
    const env = Object.fromEntries(po.env.map((e: { name: string }) => [e.name, e]));
    expect(Object.keys(env)).toEqual(['LOG_LEVEL', 'POWERTOOLS_SERVICE_NAME', 'ORDERS_TABLE', 'CUSTOMERS_TABLE', 'PAYMENT_API_KEY']);
    expect(env.ORDERS_TABLE.ref.logical_id).toBe('OrdersTable');
    expect(env.CUSTOMERS_TABLE).toMatchObject({ value: 'shop-<env>-customers', ref: null });
    expect(env.PAYMENT_API_KEY).toMatchObject({ value: null, redacted: true });
    expect(env.PAYMENT_API_KEY.evidence.quote).toBe('PAYMENT_API_KEY: <redacted>');
    expect(JSON.stringify(po)).not.toContain('fixture-not-a-real-key');
    expect(po).toMatchObject({ handler: 'app.handler', runtime: 'python3.12', code: 'src/place_order' });
  });
});

describe('code-refs', () => {
  const refs = (repo: string, file: string, extra: string[] = []) => {
    const acc = tmp + repo + '.access.json';
    writeFileSync(acc, JSON.stringify(tool('access', file, repo, extra)));
    return run(['code-refs', `fixtures/cfn/${repo}`, '--access', acc]).data;
  };
  it('finds boto3 calls on clients, Table and Bucket resources, with the environment variable they use', () => {
    const r = refs('shop-checkout', 'template.yaml');
    const po = r.handlers.find((h: { id: string }) => h.id === 'place_order_function');
    expect(po.files).toEqual(['src/place_order/app.py']);
    expect(po.calls.map((c: { line: number; service: string; operation: string; resource: { env: string } }) => [c.line, c.service, c.operation, c.resource.env])).toEqual([[16, 'dynamodb', 'GetItem', 'CUSTOMERS_TABLE'], [23, 'dynamodb', 'PutItem', 'ORDERS_TABLE']]);
    const pl = refs('shop-fulfilment', 'infra/fulfilment.template.json').handlers.find((h: { id: string }) => h.id === 'print_label_function');
    expect(pl.calls[0]).toMatchObject({ service: 's3', operation: 'PutObject', resource: { param: 'Bucket', env: 'LABELS_BUCKET' } });
  });
  it('finds AWS SDK v3 commands, including lib-dynamodb and destructured process.env', () => {
    const tp = refs('shop-checkout', 'template.yaml').handlers.find((h: { id: string }) => h.id === 'take_payment_function');
    expect(tp.plugin).toBe('js-aws-sdk-v3');
    expect(tp.calls.map((c: { service: string; operation: string; resource: { env: string } }) => [c.service, c.operation, c.resource.env])).toEqual([['dynamodb', 'UpdateItem', 'ORDERS_TABLE'], ['eventbridge', 'PutEvents', 'BUS_NAME']]);
  });
  it('an inferred edge needs an IAM grant, an environment variable and an SDK call, and cites all three', () => {
    const r = refs('shop-checkout', 'template.yaml');
    const edges = r.inferred.map(({ edge: e }: { edge: { from: string; to: string; kind: string; label: string } }) => `${e.from}>${e.to} ${e.kind} ${e.label}`).sort();
    expect(edges).toEqual([
      'order_router_function>payment_queue sqs_message SendMessage',
      'place_order_function>orders_table data_read_write PutItem',
      'place_order_function>shop_env_customers data_read_write GetItem',
      'send_receipt_function>receipts_bucket data_read_write PutObject',
      'take_payment_function>orders_table data_read_write UpdateItem',
      'take_payment_function>shop_bus eventbridge_event PutEvents',
    ]);
    const e = r.inferred.find((x: { edge: { to: string } }) => x.edge.to === 'receipts_bucket').edge;
    expect(e.evidence.map((x: { source: string; path: string; line: number }) => `${x.source} ${x.path}:${x.line}`)).toEqual(['template template.yaml:177', 'template template.yaml:150', 'code src/send_receipt/app.py:11']);
    expect(r.unmatched).toEqual([]);
  });
  it('inferred edges are ready to write and pass the schema, and a target another repository defines gets a node', () => {
    const r = refs('shop-checkout', 'template.yaml');
    expect(Object.keys(r.inferred[0].edge).sort()).toEqual(['confidence', 'evidence', 'from', 'kind', 'label', 'to']);
    expect(r.external).toEqual([expect.objectContaining({ id: 'shop_env_customers', node: {
      id: 'shop_env_customers', type: 'dynamodb_table', name: 'shop-<env>-customers', key: 'aws:dynamodb:table:shop-<env>-customers',
      resource: { provider: 'aws', type: 'AWS::DynamoDB::Table', physical_name: 'shop-<env>-customers' },
      evidence: [expect.objectContaining({ path: 'template.yaml', line: 44, quote: 'CUSTOMERS_TABLE: !Sub shop-${Env}-customers' })],
    } })]);
    const g = {
      schema: 'flowgraph/v1', meta: { part: true, extraction: { targets: [{ repo: 'shop-checkout', commit: 'c'.repeat(40) }], tools: { flowgraph: '1.0.0' }, coverage: { resources_seen: 0, resources_mapped: 0, gaps: 0 } } },
      types: catalogue.node_types, kinds: catalogue.edge_kinds, groups: [{ id: 'main', title: 'Main' }],
      nodes: [...tool('resources', 'template.yaml', 'shop-checkout').resources.filter((x: { node?: unknown }) => x.node).map((x: { node: object }) => x.node), ...r.external.map((x: { node: object }) => x.node)],
      edges: r.inferred.map((x: { edge: object }) => x.edge),
    };
    writeFileSync(tmp + 'inferred.part.yaml', stringify(g));
    const c = run(['check', tmp + 'inferred.part.yaml']);
    expect(c.data.errors).toEqual([]);
    expect(c.code).toBe(0);
  });
  it('a call without a matching grant is not inferred, and says what is missing', () => {
    const dir = tmp + 'no-grant/';
    mkdirSync(dir + 'src/order_router', { recursive: true });
    const text = readFileSync(root + 'fixtures/cfn/shop-checkout/template.yaml', 'utf8').replace(/      Policies:\n        - SQSSendMessagePolicy:\n            QueueName: !GetAtt PaymentQueue.QueueName\n/, '');
    writeFileSync(dir + 'template.yaml', text);
    writeFileSync(dir + 'src/order_router/app.py', readFileSync(root + 'fixtures/cfn/shop-checkout/src/order_router/app.py'));
    const acc = run(['access', dir + 'template.yaml', '--root', dir]).data;
    writeFileSync(tmp + 'no-grant.access.json', JSON.stringify(acc));
    const r = run(['code-refs', dir, '--access', tmp + 'no-grant.access.json']).data;
    expect(r.inferred.filter((e: { edge: { from: string } }) => e.edge.from === 'order_router_function')).toEqual([]);
    expect(r.unmatched).toContainEqual(expect.objectContaining({ function: 'OrderRouterFunction', operation: 'SendMessage', missing: ['IAM grant'] }));
  });
  it('follows CDK asset metadata to the handler code', () => {
    const r = refs('shop-ops', 'cdk.out/ShopOpsStack.template.json', ['--env', 'prod']);
    expect(r.inferred).toMatchObject([{ edge: { from: 'replay_stuck_orders', to: 'shop_env_orders', label: 'Scan, UpdateItem' }, to: { key: 'aws:dynamodb:table:shop-<env>-orders' } }]);
  });
  it('--handler reads one file without the IAM and environment join', () => {
    const r = run(['code-refs', 'fixtures/cfn/shop-fulfilment', '--handler', 'fixtures/cfn/shop-fulfilment/src/notify/app.py']).data;
    expect(r.handlers[0].calls).toMatchObject([{ service: 'dynamodb', operation: 'GetItem', resource: { env: 'CUSTOMERS_TABLE' } }]);
    expect(r.inferred).toEqual([]);
  });
});

describe('code in a build folder, wrapper libraries and imports from another repository', () => {
  const exportsOf = tmp + 'checkout.resources.json', roles = tmp + 'security.resources.json';
  const ret = (extra: string[] = []) => tool('access', 'template.yaml', 'shop-returns', ['--exports', exportsOf, '--exports', roles, ...extra]);
  beforeAll(() => {
    writeFileSync(exportsOf, run(['resources', 'fixtures/cfn/shop-checkout/template.yaml', '--root', 'fixtures/cfn/shop-checkout']).stdout);
    writeFileSync(roles, run(['resources', 'fixtures/cfn/shop-security/template.yaml', '--root', 'fixtures/cfn/shop-security']).stdout);
  });
  it('an EnvironmentType parameter renders as <env>', () => {
    const r = tool('resources', 'template.yaml', 'shop-returns').resources;
    expect(r.map((x: { physical_name: string }) => x.physical_name).slice(0, 3)).toEqual(['shop-returns-<env>', 'shop-refund-<env>', 'shop-returns-<env>']);
  });
  it('access reports a missing code path, and --code-map reads the source folder instead', () => {
    expect(ret().functions[0]).toMatchObject({ code: null, code_uri: 'build/returns/dist' });
    expect(cli(['access', 'fixtures/cfn/shop-returns/template.yaml', '--code-map', 'build']).code).toBe(1);
    expect(ret(['--code-map', 'build/*/dist=code/*/src']).functions[0]).toMatchObject({ code: 'code/returns/src', code_uri: 'build/returns/dist', code_mapped_from: 'build/*/dist=code/*/src' });
  });
  it('--exports resolves an import of another repository\'s export to its resource', () => {
    const g = ret().functions[0].grants.find((x: { actions: string[] }) => x.actions.includes('dynamodb:GetItem'));
    // the exporting repository's node id, so every repository names the table the same way
    expect(g.resources[0]).toMatchObject({ text: 'arn:aws:dynamodb:<region>:<acct>:table/shop-<env>-orders', end: { id: 'orders_table', key: 'aws:dynamodb:table:shop-<env>-orders' } });
    expect(tool('access', 'template.yaml', 'shop-returns').functions[0].grants[0].resources[0].text).toContain('<import:shop-<env>-orders-table>');
  });
  it('a role imported from another repository brings its grants, with their evidence there', () => {
    const f = ret().functions.find((x: { id: string }) => x.id === 'refund_function');
    expect(f.role).toBe('shop-security:RefundRole');
    expect(f.grants).toMatchObject([{ source: 'imported-role:shop-security/RefundRole', actions: ['dynamodb:UpdateItem'], evidence: { repo: 'shop-security', line: 22 }, resources: [{ end: { id: 'orders_table', key: 'aws:dynamodb:table:shop-<env>-orders' } }] }]);
  });
  it('--sdk-wrapper turns wrapper classes built on an environment variable into calls, and follows every import', () => {
    const acc = tmp + 'returns.access.json';
    writeFileSync(acc, JSON.stringify(ret(['--code-map', 'build/*/dist=code/*/src'])));
    const plain = run(['code-refs', 'fixtures/cfn/shop-returns', '--access', acc]).data;
    expect(plain.handlers[0].files).toEqual(['code/returns/src/function.py', 'code/returns/src/returns/adapters/orders.py', 'code/returns/src/returns/adapters/queue.py']);
    expect(plain.handlers[1].files).toEqual(['code/returns/src/refund.py', 'code/returns/src/returns/adapters/orders.py']);
    expect(plain.inferred).toEqual([]);
    const r = run(['code-refs', 'fixtures/cfn/shop-returns', '--access', acc, '--sdk-wrapper', 'shoplib_ddb=dynamodb', '--sdk-wrapper', 'shoplib_sqs=sqs']).data;
    expect(r.handlers[0].calls.map((c: { service: string; via: string; resource: { env: string } }) => [c.service, c.via, c.resource.env])).toEqual([['dynamodb', 'shoplib_ddb', 'ORDERS_TABLE'], ['sqs', 'shoplib_sqs', 'RETURNS_QUEUE_URL']]);
    expect(r.inferred.map(({ edge: e }: { edge: { from: string; to: string; kind: string; label: string } }) => `${e.from}>${e.to} ${e.kind} ${e.label}`)).toEqual([
      'returns_function>orders_table data_read_write GetItem, UpdateItem',
      'returns_function>returns_queue sqs_message SendMessage',
      'refund_function>orders_table data_read_write UpdateItem',
    ]);
    expect(r.unmatched).toEqual([]);
    expect(r.external[0].node).toMatchObject({ key: 'aws:dynamodb:table:shop-<env>-orders', resource: { type: 'AWS::DynamoDB::Table' } });
    expect(cli(['code-refs', 'fixtures/cfn/shop-returns', '--sdk-wrapper', 'shoplib_ddb']).code).toBe(2);
  });
  it('links keeps apart two resources that other repositories export under the same node id', () => {
    const t = tmp + 'two-queues.yaml';
    writeFileSync(t, `Resources:\n  Fn:\n    Type: AWS::Lambda::Function\n    Properties: {FunctionName: fn, Runtime: python3.13, Handler: a.h, Code: {ZipFile: x}}\n`
      + `  A:\n    Type: AWS::Lambda::EventSourceMapping\n    Properties: {FunctionName: !Ref Fn, EventSourceArn: !ImportValue shop-checkout-x-q-arn}\n`
      + `  B:\n    Type: AWS::Lambda::EventSourceMapping\n    Properties: {FunctionName: !Ref Fn, EventSourceArn: !ImportValue shop-other-x-q-arn}\n`);
    const node = (repo: string, name: string) => ({ logical_id: 'Q', node: { id: 'q', type: 'sqs_queue', name, resource: { provider: 'aws', type: 'AWS::SQS::Queue', stack: repo, logical_id: 'Q', physical_name: name } } });
    for (const repo of ['shop-checkout', 'shop-other']) writeFileSync(tmp + repo + '.q.json', JSON.stringify({ repo, resources: [node(repo, repo + '-q')], exports: [{ name: '<stack>-x-q-arn', logical_id: 'Q', key: `aws:sqs:queue:${repo}-q`, line: 1 }] }));
    const r = run(['links', t, '--exports', tmp + 'shop-checkout.q.json', '--exports', tmp + 'shop-other.q.json']).data;
    expect(r.links.map((l: { edge: { from: string } }) => l.edge.from).sort()).toEqual(['q', 'shop_other_q']);
  });
});

describe('sfn', () => {
  it('lists states and the resource each task calls, through Parallel and Map', () => {
    const r = run(['sfn', 'fixtures/cfn/parsers/template.yaml', '--root', 'fixtures/cfn/parsers']).data;
    expect(r.states).toBe(9);
    expect(r.tasks.map((t: { path: string; service: string; action: string; target: { id: string } }) => [t.path, t.service, t.action, t.target?.id])).toEqual([
      ['Work', 'lambda', 'invoke', 'every_event_function'],
      ['Fan/0/SaveItem', 'dynamodb', 'putItem', 'items_table'],
      ['Fan/1/Tell', 'sns', 'publish', 'notice_topic'],
      ['EachItem/Announce', 'events', 'putEvents', 'items_bus'],
      ['Invoke', 'lambda', 'invoke', 'every_event_function'],
      ['Archive', 's3', 'putObject', 'demo_archive'],
    ]);
  });
  it('reads a definition file on its own, leaving substitutions unresolved', () => {
    const r = run(['sfn', 'fixtures/cfn/parsers/statemachine/pipeline.asl.yaml', '--root', 'fixtures/cfn/parsers']).data;
    expect(r.tasks.find((t: { name: string }) => t.name === 'SaveItem')).toMatchObject({ value: '<TableName>', target: null });
    expect(r.tasks.find((t: { name: string }) => t.name === 'Archive').target.key).toBe('aws:s3:bucket:demo-archive');
  });
  it('a template with several state machines needs --id', () => {
    expect(cli(['sfn', 'fixtures/cfn/shop-checkout/template.yaml']).code).toBe(1);
  });
});

describe('merge', () => {
  const parts = ['fixtures/merge/checkout.part.yaml', 'fixtures/merge/fulfilment.part.yaml'];
  it('joins nodes by key into the node that defines the resource, and rewrites edges', () => {
    const r = run(['merge', ...parts]).data;
    expect(r.joined).toEqual([{ key: 'aws:dynamodb:table:shop-<env>-customers', ids: ['customers_table', 'shop_env_customers'], into: 'customers_table' }]);
    const g = r.graph;
    expect(g.nodes.map((n: { id: string }) => n.id)).toEqual(['web_shop', 'place_order', 'orders_table', 'customers_table', 'notify', 'orders_table_shop_fulfilment']);
    expect(g.edges.map((e: { from: string; to: string }) => `${e.from}>${e.to}`)).toEqual(['web_shop>place_order', 'place_order>orders_table', 'place_order>customers_table', 'notify>customers_table', 'notify>orders_table_shop_fulfilment']);
    const c = g.nodes.find((n: { id: string }) => n.id === 'customers_table');
    expect(c.resource.logical_id).toBe('CustomersTable');
    expect(c.evidence.map((e: { repo: string }) => e.repo)).toEqual(['shop-fulfilment', 'shop-checkout']);
  });
  it('lists conflicts: a type defined twice differently, and the same id for different resources', () => {
    const r = run(['merge', ...parts]).data;
    expect(r.conflicts.map((c: { kind: string; subject: string; resolution: string }) => [c.kind, c.subject, c.resolution])).toEqual([
      ['type', 'lambda', 'kept the definition from fixtures/merge/checkout.part.yaml'],
      ['id-collision', 'orders_table', 'renamed the node from fixtures/merge/fulfilment.part.yaml to orders_table_shop_fulfilment'],
    ]);
  });
  it('combines meta: targets, coverage, gaps and assumptions; the result is no longer partial and passes check', () => {
    const r = run(['merge', ...parts, '-o', tmp + 'merged.yaml']).data;
    expect(r).toMatchObject({ ok: true, nodes: 6, edges: 5 });
    const g = parse(readFileSync(tmp + 'merged.yaml', 'utf8'));
    expect(g.meta.part).toBeUndefined();
    expect(g.meta.extraction.targets.map((t: { repo: string }) => t.repo)).toEqual(['shop-checkout', 'shop-fulfilment']);
    expect(g.meta.extraction.coverage).toEqual({ resources_seen: 6, resources_mapped: 5, gaps: 1 });
    expect(g.meta.assumptions).toEqual([{ id: 'a1', text: 'The web shop calls the API', affects: ['web_shop>place_order'] }]);
    const c = cli(['check', tmp + 'merged.yaml']);
    expect(c.code, c.stdout).toBe(0);
  });
  it('rewrites assumption targets when a node is joined under another id', () => {
    const p = parse(readFileSync(root + parts[0]!, 'utf8'));
    p.meta.assumptions.push({ id: 'a2', text: 'customers are read on every order', affects: ['place_order>shop_env_customers'] });
    writeFileSync(tmp + 'checkout-a2.part.yaml', stringify(p));
    const g = run(['merge', tmp + 'checkout-a2.part.yaml', parts[1]!]).data.graph;
    expect(g.meta.assumptions[1].affects).toEqual(['place_order>customers_table']);
  });
});

describe('coverage', () => {
  const scanTo = (repo: string) => { const f = tmp + repo + '.scan.json'; writeFileSync(f, run(['scan', `fixtures/cfn/${repo}`]).stdout); return f; };
  /** A partial graph with a node for every resource `resources` says becomes one. */
  const graphFor = (repo: string, file: string, drop: string[] = []) => {
    const res = tool('resources', file, repo).resources.filter((r: { node?: unknown; logical_id: string }) => r.node && !drop.includes(r.logical_id));
    return {
      schema: 'flowgraph/v1', meta: { part: true, extraction: { targets: [{ repo, commit: 'c'.repeat(40) }], tools: { flowgraph: '1.0.0' }, coverage: { resources_seen: 0, resources_mapped: 0, gaps: 0 }, gaps: [] as object[] } },
      types: { ...catalogue.node_types, unmapped: { label: 'Other' } }, kinds: catalogue.edge_kinds, groups: [{ id: 'main', title: 'Main' }],
      nodes: res.map((r: { node: { type: string | null } }) => ({ ...r.node, type: r.node.type ?? 'unmapped' })), edges: [],
    };
  };
  it('reports nothing missing when every resource is mapped and every unsupported file is a gap', () => {
    const g = graphFor('shop-ops', 'cdk.out/ShopOpsStack.template.json');
    g.meta.extraction.gaps.push({ repo: 'shop-ops', path: 'infra/alerts.tf', text: 'Terraform alerts topic, not read' }, { repo: 'shop-ops', path: 'reports/cdk.json', text: 'CDK app, nothing synthesized: asked the owner' });
    g.meta.extraction.coverage = { resources_seen: 1, resources_mapped: 1, gaps: 2 };
    writeFileSync(tmp + 'ops.yaml', stringify(g));
    const r = run(['coverage', tmp + 'ops.yaml', scanTo('shop-ops')]);
    expect(r.code).toBe(0);
    expect(r.data).toMatchObject({ ok: true, resources_seen: 1, resources_mapped: 1, gaps: 2, ignored: 5, unexplained: [], counts_match: true });
    expect(r.data.by_repo).toEqual({ 'shop-ops': { resources_seen: 1, resources_mapped: 1, gaps: 2 } });
  });
  it('lists a missing resource and an unexplained unsupported file, and exits 1', () => {
    writeFileSync(tmp + 'ops-missing.yaml', stringify(graphFor('shop-ops', 'cdk.out/ShopOpsStack.template.json', ['ReplayStuckOrders9A1E7F2C'])));
    const r = run(['coverage', tmp + 'ops-missing.yaml', scanTo('shop-ops')]);
    expect(r.code).toBe(1);
    expect(r.data.unexplained).toEqual([
      { repo: 'shop-ops', path: 'cdk.out/ShopOpsStack.template.json', logical_id: 'ReplayStuckOrders9A1E7F2C', type: 'AWS::Lambda::Function', status: 'unexplained', reason: 'not in the graph' },
      { repo: 'shop-ops', path: 'infra/alerts.tf', status: 'unexplained', reason: 'Terraform is not read by the extractor' },
      { repo: 'shop-ops', path: 'reports/cdk.json', status: 'unexplained', reason: 'CDK app with no synthesized cdk.out committed; CDK apps are never run' },
    ]);
  });
  it('a resource listed as a gap is explained; a type outside the catalogue says so', () => {
    const g = graphFor('shop-fulfilment', 'infra/fulfilment.template.json', ['StockStream', 'CustomersTable']);
    g.meta.extraction.gaps.push({ repo: 'shop-fulfilment', path: 'infra/fulfilment.template.json', resource: 'CustomersTable', text: 'drawn in the checkout graph' });
    writeFileSync(tmp + 'ff.yaml', stringify(g));
    const r = run(['coverage', tmp + 'ff.yaml', scanTo('shop-fulfilment')]).data;
    expect(r.items.find((i: { logical_id: string }) => i.logical_id === 'CustomersTable')).toMatchObject({ status: 'gap', reason: 'drawn in the checkout graph' });
    expect(r.unexplained).toEqual([expect.objectContaining({ logical_id: 'StockStream', reason: 'not in the graph' })]);
    const p = graphFor('shop-returns', 'template.yaml', ['ReturnsArchive']);
    writeFileSync(tmp + 'returns.yaml', stringify(p));
    const pr = run(['coverage', tmp + 'returns.yaml', scanTo('shop-returns')]).data;
    expect(pr.unexplained).toEqual([expect.objectContaining({ logical_id: 'ReturnsArchive', reason: 'type AWS::Glue::Database is not in the catalogue; map it to a node or list it as a gap' })]);
    expect(r.counts_match).toBe(false);
    expect(r.next).toContain('copy by_repo[<repo>]');
  });
  it('matches nodes by key when they have no logical id from this template', () => {
    const g = graphFor('shop-checkout', 'template.yaml');
    const orders = g.nodes.find((n: { id: string }) => n.id === 'orders_table');
    delete orders.resource;
    writeFileSync(tmp + 'ck.yaml', stringify(g));
    const r = run(['coverage', tmp + 'ck.yaml', scanTo('shop-checkout')]).data;
    expect(r.items.find((i: { logical_id: string }) => i.logical_id === 'OrdersTable')).toMatchObject({ status: 'mapped', node: 'orders_table' });
    expect(r.ok).toBe(true);
    expect(r.resources_seen).toBe(13); // 15 resources including the implicit API, less 2 ignored
  });
  it('counts per repository, and a node only maps a resource of its own type', () => {
    const ck = graphFor('shop-checkout', 'template.yaml');
    const ops = graphFor('shop-ops', 'cdk.out/ShopOpsStack.template.json');
    // a schedule node naming the rule's logical id does not map the function
    ops.nodes.push({ id: 'x', type: 'external', name: 'x', key: 'external:x', resource: { provider: 'aws', type: 'AWS::Events::Rule', stack: 'ShopOpsStack', logical_id: 'ReplayStuckOrders9A1E7F2C' }, evidence: [] });
    ops.nodes = ops.nodes.filter((n: { id: string }) => n.id !== 'replay_stuck_orders');
    const g = { ...ck, nodes: [...ck.nodes, ...ops.nodes], meta: { ...ck.meta, extraction: { ...ck.meta.extraction, targets: [...ck.meta.extraction.targets, ...ops.meta.extraction.targets] } } };
    writeFileSync(tmp + 'two.yaml', stringify(g));
    const r = run(['coverage', tmp + 'two.yaml', scanTo('shop-checkout'), scanTo('shop-ops')]).data;
    expect(r.by_repo).toEqual({ 'shop-checkout': { resources_seen: 13, resources_mapped: 13, gaps: 0 }, 'shop-ops': { resources_seen: 1, resources_mapped: 0, gaps: 0 } });
    expect(r.unexplained.map((i: { logical_id?: string; path: string }) => i.logical_id ?? i.path)).toEqual(['ReplayStuckOrders9A1E7F2C', 'infra/alerts.tf', 'reports/cdk.json']);
  });
});

describe('diff', () => {
  it('reports nothing for the same graph', () => {
    const r = run(['diff', 'examples/shop-orders.yaml', 'examples/shop-orders.yaml']).data;
    expect(r.same).toBe(true);
    expect(r.summary).toEqual({ nodes_added: 0, nodes_removed: 0, nodes_changed: 0, edges_added: 0, edges_removed: 0, edges_changed: 0 });
  });
  it('reports added, removed and changed nodes and edges', () => {
    const g = parse(readFileSync(root + 'examples/shop-orders.yaml', 'utf8'));
    g.nodes = g.nodes.filter((n: { id: string }) => n.id !== 'psp');
    g.edges = g.edges.filter((e: { from: string; to: string }) => e.from !== 'psp' && e.to !== 'psp');
    g.nodes.push({ id: 'fraud_check', type: 'lambda', name: 'FraudCheckFunction' });
    g.edges.push({ from: 'take_payment', to: 'fraud_check', kind: 'api_call', label: 'score order' });
    g.nodes.find((n: { id: string }) => n.id === 'orders').name = 'shop-orders-v2';
    g.edges.find((e: { from: string; to: string }) => e.from === 'customer' && e.to === 'checkout_api').label = 'HTTPS POST /v2/orders';
    writeFileSync(tmp + 'shop-changed.yaml', stringify(g));
    const r = run(['diff', 'examples/shop-orders.yaml', tmp + 'shop-changed.yaml']).data;
    expect(r.same).toBe(false);
    expect(r.nodes.added).toEqual([{ id: 'fraud_check', type: 'lambda', name: 'FraudCheckFunction' }]);
    expect(r.nodes.removed).toEqual([{ id: 'psp', type: 'external', name: 'Payment provider' }]);
    expect(r.nodes.changed).toEqual([{ id: 'orders', fields: { name: { from: 'shop-orders', to: 'shop-orders-v2' } } }]);
    expect(r.edges.added).toEqual([{ edge: 'take_payment>fraud_check', kind: 'api_call', label: 'score order' }]);
    expect(r.edges.removed.map((e: { edge: string }) => e.edge).every((e: string) => e.includes('psp'))).toBe(true);
    expect(r.edges.changed).toEqual([{ edge: 'customer>checkout_api', fields: { label: { from: 'HTTPS POST /orders', to: 'HTTPS POST /v2/orders' } } }]);
  });
  it('--by key pairs nodes whose ids changed', () => {
    const r = run(['diff', 'fixtures/merge/checkout.part.yaml', 'fixtures/merge/checkout.part.yaml', '--by', 'key']).data;
    expect(r.same).toBe(true);
    const g = parse(readFileSync(root + 'fixtures/merge/checkout.part.yaml', 'utf8'));
    g.nodes.find((n: { id: string }) => n.id === 'orders_table').id = 'orders';
    for (const e of g.edges) if (e.to === 'orders_table') e.to = 'orders';
    writeFileSync(tmp + 'renamed.yaml', stringify(g));
    expect(run(['diff', 'fixtures/merge/checkout.part.yaml', tmp + 'renamed.yaml']).data.summary).toMatchObject({ nodes_added: 1, nodes_removed: 1 });
    const byKey = run(['diff', 'fixtures/merge/checkout.part.yaml', tmp + 'renamed.yaml', '--by', 'key']).data;
    expect(byKey.summary).toMatchObject({ nodes_added: 0, nodes_removed: 0, nodes_changed: 1, edges_added: 0, edges_removed: 0 });
    expect(byKey.nodes.changed[0].fields.id).toEqual({ from: 'orders_table', to: 'orders' });
  });
  it('a second run at the same commit gives the same ids and edges (criterion 4 on the fixtures)', () => {
    const once = () => ['shop-checkout:template.yaml', 'shop-fulfilment:infra/fulfilment.template.json'].map(x => { const [repo, file] = x.split(':'); return [cli(['resources', `fixtures/cfn/${repo}/${file}`, '--root', `fixtures/cfn/${repo}`]).stdout, cli(['links', `fixtures/cfn/${repo}/${file}`, '--root', `fixtures/cfn/${repo}`]).stdout]; });
    expect(once()).toEqual(once());
  });
});

describe('schema', () => {
  it('prints the JSON Schema, the catalogue and the authoring guide', () => {
    const r = run(['schema']).data;
    expect(r.schema.$schema).toContain('2020-12');
    expect(Object.keys(r.catalogue.node_types)).toEqual(['lambda', 'step_function', 'sqs_queue', 'dlq', 'dynamodb_table', 's3_bucket', 'eventbridge_bus', 'api', 'kinesis_stream', 'sns_topic', 'external']);
    expect(r.guide).toContain('# Writing an extracted flowgraph/v1 file');
    expect(Object.keys(run(['schema', '--only', 'guide']).data)).toEqual(['guide']);
    expect(cli(['schema', '--only', 'nope']).code).toBe(2);
  });
  it('the catalogue maps every resource type in the spec table', () => {
    const m = Object.fromEntries(Object.entries(catalogue.resources).map(([k, v]) => [k, v.type]));
    expect(m).toMatchObject({
      'AWS::Lambda::Function': 'lambda', 'AWS::Serverless::Function': 'lambda', 'AWS::StepFunctions::StateMachine': 'step_function', 'AWS::Serverless::StateMachine': 'step_function',
      'AWS::SQS::Queue': 'sqs_queue', 'AWS::DynamoDB::Table': 'dynamodb_table', 'AWS::Serverless::SimpleTable': 'dynamodb_table', 'AWS::S3::Bucket': 's3_bucket',
      'AWS::Events::EventBus': 'eventbridge_bus', 'AWS::ApiGateway::RestApi': 'api', 'AWS::ApiGatewayV2::Api': 'api', 'AWS::Serverless::Api': 'api', 'AWS::Serverless::HttpApi': 'api', 'AWS::SNS::Topic': 'sns_topic',
    });
    expect(catalogue.resources['AWS::SQS::Queue']!.dead_letter_type).toBe('dlq');
    for (const t of ['AWS::IAM::Role', 'AWS::IAM::Policy', 'AWS::Logs::LogGroup', 'AWS::Lambda::Permission', 'AWS::Lambda::Version', 'AWS::Lambda::Alias', 'AWS::Lambda::LayerVersion', 'AWS::CloudWatch::Alarm']) expect(catalogue.ignored[t], t).toBeTruthy();
  });
});
