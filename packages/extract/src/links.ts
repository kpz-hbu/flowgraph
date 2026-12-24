// links <template>: declared edges with evidence. SAM events, event source mappings, EventBridge rule and Scheduler
// targets, S3 notifications, SNS subscriptions, DLQ and on-failure / on-success destinations, Step Functions tasks.
import { catalogue } from './catalogue.ts';
import { definitionOf, tasks } from './sfn.ts';
import { asArray, DEFAULT_BUS, externalEnd, externalNode, isObj, snake, Template, type End, type Evidence, type ExternalNode, type Json, type NodeResource, type Obj } from './template.ts';

export interface Link {
  from: End;
  to: End;
  kind: string;
  /** Left out when the template gives no label. */
  label?: string;
  confidence: 'declared';
  /** Which template construct states the link. */
  source: string;
  attrs?: Record<string, string[]>;
  evidence: Evidence[];
  /** The edge to write, with node ids suggested from logical ids. */
  edge: { from: string; to: string; kind: string; label?: string; confidence: 'declared'; attrs?: Record<string, string[]>; evidence: Evidence[] };
}
/** An endpoint this template refers to but does not define, with the node to write for it. */
export type ExternalEnd = End & { node: ExternalNode };
export interface LinksReport { template: string; repo: string; commit?: string; links: Link[]; external: ExternalEnd[]; gaps: { line: number; text: string }[] }

const slug = (s: string) => s.toLowerCase().replace(/<([^>]+)>/g, '$1').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^(\d)/, 'n$1') || 'external';
const external = (name: string, id?: string, more: { key?: string; resource?: NodeResource; line?: number } = {}): End =>
  ({ id: id ?? slug(name), name, type: 'external', external: true, ...more });
const arr = (v: Json | undefined, t: Template) => asArray(v).map(x => t.str(x)).filter((x): x is string => !!x);

export function links(t: Template): LinksReport {
  /** The line of a key, or the fallback when the key is absent. */
  const at = (o: unknown, key: string, fallback: number) => t.lines.of(o, key) ?? fallback;
  const construct = (type: string, logical_id: string): NodeResource => ({ provider: 'aws', type, stack: t.stack, logical_id });
  const out = new Map<string, Link>();
  const gaps: { line: number; text: string }[] = [];
  const add = (from: End | null, to: End | null, kind: string, label: string, source: string, line: number, attrs?: Record<string, string[]>, ev?: Evidence) => {
    if (!from || !to) { gaps.push({ line, text: `${source}: ${!from ? 'source' : 'target'} could not be resolved` }); return; }
    // an endpoint this template does not define is named on the construct's line, unless a closer line is known
    if (!ev) { if (from.external && !from.line) from = { ...from, line }; if (to.external && !to.line) to = { ...to, line }; }
    const k = `${from.key ?? from.id}>${to.key ?? to.id}>${kind}`;
    const evidence = ev ?? t.evidence(line);
    const prev = out.get(k);
    if (prev) {
      if (label && !(prev.label ?? '').split(' · ').includes(label)) prev.label = prev.label ? `${prev.label} · ${label}` : label;
      for (const [a, vs] of Object.entries(attrs ?? {})) prev.attrs = { ...prev.attrs, [a]: [...new Set([...(prev.attrs?.[a] ?? []), ...vs])] };
      if (!prev.evidence.some(e => e.path === evidence.path && e.line === evidence.line)) prev.evidence.push(evidence);
      return;
    }
    out.set(k, { from, to, kind, ...(label ? { label } : {}), confidence: 'declared', source, ...(attrs && Object.keys(attrs).length ? { attrs } : {}), evidence: [evidence], edge: null as never });
  };
  const self = (id: string) => t.endFor(id);
  /** The bus a rule or event listens on; `line` names it, for the node of a bus another repository defines. */
  const busOf = (v: Json | undefined, line?: number): End => {
    if (v == null) return DEFAULT_BUS;
    const r = t.refOf(v);
    if (r) return r.external && line ? { ...r, line } : r;
    const name = t.str(v);
    return name === 'default' || !name ? DEFAULT_BUS : { ...externalEnd('eventbridge_bus', name), ...(line ? { line } : {}) };
  };
  const destKind = (e: End | null) => ({ sqs_queue: 'sqs_message', dlq: 'sqs_message', sns_topic: 'sns_message', eventbridge_bus: 'eventbridge_event' } as Record<string, string>)[e?.type ?? ''] ?? 'invocation_or_api_call';
  const destinations = (fn: End, dc: Json | undefined, line: number, how: string) => {
    if (!isObj(dc)) return;
    if (isObj(dc.OnFailure) && dc.OnFailure.Destination !== undefined) add(fn, t.refOf(dc.OnFailure.Destination), 'failure_to_dlq', `on failure${how}`, 'on-failure-destination', t.line(dc, 'OnFailure'));
    if (isObj(dc.OnSuccess) && dc.OnSuccess.Destination !== undefined) { const to = t.refOf(dc.OnSuccess.Destination); add(fn, to, destKind(to), 'on success', 'on-success-destination', t.line(dc, 'OnSuccess')); }
  };
  const patternAttrs = (p: Json | undefined): { label: string; attrs: Record<string, string[]> } => {
    const pat = typeof p === 'string' ? (() => { try { return JSON.parse(p) as Json; } catch { return null; } })() : p;
    if (!isObj(pat)) return { label: '', attrs: {} };
    const attrs: Record<string, string[]> = {};
    for (const k of ['source', 'detail-type']) { const v = arr(pat[k], t); if (v.length) attrs[k.replace('-', '_')] = v; }
    return { label: Object.entries(attrs).map(([k, v]) => `${k.replace('_', '-')}=${v.join('|')}`).join(' '), attrs };
  };
  const s3Filter = (f: Json | undefined) => {
    const attrs: Record<string, string[]> = {};
    const rules = isObj(f) && isObj(f.S3Key) ? asArray(f.S3Key.Rules) : [];
    for (const r of rules) if (isObj(r) && typeof r.Name === 'string') { const v = t.str(r.Value); if (v) (attrs['s3_' + r.Name.toLowerCase()] ??= []).push(v); }
    return attrs;
  };
  const s3Label = (events: Json | undefined, attrs: Record<string, string[]>) =>
    [arr(events, t).join(', '), ...Object.entries(attrs).map(([k, v]) => `${k.slice(3)} ${v.join(' ')}`)].filter(Boolean).join(' · ');

  /** SAM Events on a function or state machine. */
  const samEvents = (id: string, events: Json | undefined) => {
    if (!isObj(events)) return;
    const target = self(id);
    for (const [evName, ev] of Object.entries(events)) {
      if (!isObj(ev) || typeof ev.Type !== 'string') continue;
      const spec = catalogue.sam_events[ev.Type];
      const p = isObj(ev.Properties) ? ev.Properties : {};
      const line = t.line(events, evName);
      const src = `sam-event:${ev.Type}`;
      if (!spec) { gaps.push({ line, text: `SAM event type ${ev.Type} is not in the catalogue` }); continue; }
      switch (spec.source) {
        case 'property': {
          const from = t.refOf(p[spec.property!]);
          let label = '', attrs: Record<string, string[]> = {};
          if (ev.Type === 'S3') { attrs = s3Filter(p.Filter); label = s3Label(p.Events, attrs); }
          else if (ev.Type === 'SNS') label = isObj(p.FilterPolicy) ? 'filter ' + Object.entries(p.FilterPolicy).map(([k, v]) => `${k}=${arr(v, t).join('|')}`).join(' ') : 'subscription';
          else if (ev.Type === 'SQS') label = p.BatchSize !== undefined ? `batch ${t.str(p.BatchSize) ?? ''}`.trim() : 'messages';
          else {
            const filters = isObj(p.FilterCriteria) ? asArray(p.FilterCriteria.Filters).map(f => (isObj(f) ? t.str(f.Pattern) : undefined)).filter(Boolean) : [];
            label = [`stream ${t.str(p.StartingPosition) ?? ''}`.trim(), ...filters].join(' · ');
            destinations(target, p.DestinationConfig, line, ' (stream batch)');
          }
          add(from, target, spec.kind, label, src, line, attrs);
          break;
        }
        case 'api': {
          const from = p[spec.property!] !== undefined ? t.refOf(p[spec.property!]) : t.endFor(spec.implicit!);
          add(from, target, spec.kind, `${(t.str(p.Method) ?? 'ANY').toUpperCase()} ${t.str(p.Path) ?? '/'}`, src, line);
          break;
        }
        case 'bus': {
          const from = busOf(p[spec.property!], t.lines.of(p, spec.property!));
          const { label, attrs } = patternAttrs(p.Pattern);
          add(from, target, spec.kind, label, src, line, attrs);
          if (isObj(p.DeadLetterConfig)) add(from, t.refOf(p.DeadLetterConfig.Arn), 'failure_to_dlq', 'undeliverable events', 'rule-target-dlq', t.line(p, 'DeadLetterConfig'));
          break;
        }
        case 'external': {
          const local = spec.property ? t.refOf(p[spec.property]) : null;
          const name = spec.name!.replace(/\{(\w+)\}/g, (_m, k: string) => (k === spec.property && local ? local.name : arr(p[k], t).join(', ') || k));
          // a schedule belongs to the one event that declares it, so functions on the same rate do not share a node
          const sched = ev.Type.startsWith('Schedule');
          // SAM names the rule or schedule it generates <Function><Event>
          const more = sched
            ? { key: `external:schedule:${t.stack}/${id}${evName}`, resource: construct(ev.Type === 'Schedule' ? 'AWS::Events::Rule' : 'AWS::Scheduler::Schedule', `${id}${evName}`), line: at(p, 'Schedule', line) }
            : { key: `external:${ev.Type.toLowerCase()}:${t.stack}/${id}/${evName}`, resource: { provider: 'external', type: `SAM event ${ev.Type}`, stack: t.stack }, line: spec.property ? at(p, spec.property, line) : line };
          const from = local?.logical_id ? { ...local, type: local.type ?? 'external' } : external(name, sched ? `${target.id}_${snake(evName)}` : undefined, more);
          add(from, target, spec.kind, ev.Type.startsWith('Schedule') ? '' : evName, src, line);
          if (isObj(p.DeadLetterConfig)) add(from, t.refOf(p.DeadLetterConfig.Arn), 'failure_to_dlq', 'undeliverable events', 'schedule-dlq', t.line(p, 'DeadLetterConfig'));
          break;
        }
      }
    }
  };

  for (const [id, r] of Object.entries(t.resources)) {
    const p = t.props(id);
    const line = t.resourceLine(id);
    switch (r.Type) {
      case 'AWS::Serverless::Function': {
        samEvents(id, p.Events);
        if (isObj(p.DeadLetterQueue)) add(self(id), t.refOf(p.DeadLetterQueue.TargetArn), 'failure_to_dlq', 'on failure', 'dead-letter-queue', t.line(p, 'DeadLetterQueue'));
        if (isObj(p.EventInvokeConfig)) destinations(self(id), p.EventInvokeConfig.DestinationConfig, t.line(p, 'EventInvokeConfig'), ' (async)');
        break;
      }
      case 'AWS::Lambda::Function':
        if (isObj(p.DeadLetterConfig)) add(self(id), t.refOf(p.DeadLetterConfig.TargetArn), 'failure_to_dlq', 'on failure', 'dead-letter-queue', t.line(p, 'DeadLetterConfig'));
        break;
      case 'AWS::Lambda::EventSourceMapping': {
        const from = t.refOf(p.EventSourceArn);
        const fn = t.refOf(p.FunctionName);
        const srcType = from?.logical_id ? t.typeOf(from.logical_id) : undefined;
        const kind = from?.type === 'dynamodb_table' ? 'dynamodb_stream' : from?.type === 'sqs_queue' || from?.type === 'dlq' ? 'sqs_message'
          : srcType === 'AWS::Kinesis::Stream' || from?.key?.startsWith('aws:kinesis:') ? 'kinesis_stream' : 'invocation_or_api_call';
        const label = p.StartingPosition !== undefined ? `stream ${t.str(p.StartingPosition)}` : p.BatchSize !== undefined ? `batch ${t.str(p.BatchSize)}` : 'event source mapping';
        add(from, fn, kind, label, 'event-source-mapping', line);
        if (fn) destinations(fn, p.DestinationConfig, line, ' (stream batch)');
        break;
      }
      case 'AWS::Lambda::EventInvokeConfig': {
        const fn = t.refOf(p.FunctionName);
        if (fn) destinations(fn, p.DestinationConfig, line, ' (async)');
        else gaps.push({ line, text: 'event invoke config: function could not be resolved' });
        break;
      }
      case 'AWS::Events::Rule': {
        const sched = t.str(p.ScheduleExpression);
        const from = sched ? external(`Schedule ${sched}`, t.nodeId(id), { key: `external:schedule:${t.stack}/${id}`, resource: construct(r.Type, id), line: at(p, 'ScheduleExpression', line) }) : busOf(p.EventBusName, t.lines.of(p, 'EventBusName'));
        const { label, attrs } = patternAttrs(p.EventPattern);
        for (const tg of asArray(p.Targets)) {
          if (!isObj(tg)) continue;
          const tl = t.line(tg);
          add(from, t.refOf(tg.Arn), sched ? 'schedule' : 'eventbridge_event', sched ? '' : label, 'rule-target', tl, sched ? undefined : attrs);
          if (isObj(tg.DeadLetterConfig)) add(from, t.refOf(tg.DeadLetterConfig.Arn), 'failure_to_dlq', 'undeliverable events', 'rule-target-dlq', t.line(tg, 'DeadLetterConfig'));
        }
        break;
      }
      case 'AWS::Scheduler::Schedule': {
        const from = external(`Schedule ${t.str(p.ScheduleExpression) ?? ''}`.trim(), t.nodeId(id), { key: `external:schedule:${t.stack}/${id}`, resource: construct(r.Type, id), line: at(p, 'ScheduleExpression', line) });
        if (isObj(p.Target)) {
          add(from, t.refOf(p.Target.Arn), 'schedule', '', 'schedule-target', t.line(p, 'Target'));
          if (isObj(p.Target.DeadLetterConfig)) add(from, t.refOf(p.Target.DeadLetterConfig.Arn), 'failure_to_dlq', 'undeliverable events', 'schedule-dlq', t.line(p.Target, 'DeadLetterConfig'));
        }
        break;
      }
      case 'AWS::S3::Bucket': {
        const nc = isObj(p.NotificationConfiguration) ? p.NotificationConfiguration : {};
        for (const [section, prop] of [['LambdaConfigurations', 'Function'], ['QueueConfigurations', 'Queue'], ['TopicConfigurations', 'Topic']] as const) {
          for (const c of asArray(nc[section])) {
            if (!isObj(c)) continue;
            const attrs = s3Filter(c.Filter);
            add(self(id), t.refOf(c[prop]), 's3_event', s3Label(c.Event, attrs), 's3-notification', t.line(c), attrs);
          }
        }
        if (isObj(nc.EventBridgeConfiguration) && t.str(nc.EventBridgeConfiguration.EventBridgeEnabled) === 'true')
          add(self(id), DEFAULT_BUS, 's3_event', 'EventBridge notifications', 's3-notification', t.line(nc, 'EventBridgeConfiguration'));
        break;
      }
      case 'AWS::SNS::Topic':
        for (const s of asArray(p.Subscription)) if (isObj(s)) add(self(id), subscriber(t, s), 'sns_message', 'subscription', 'sns-subscription', t.line(s));
        break;
      case 'AWS::SNS::Subscription': {
        const topic = t.refOf(p.TopicArn);
        const label = isObj(p.FilterPolicy) ? 'filter ' + Object.entries(p.FilterPolicy).map(([k, v]) => `${k}=${arr(v, t).join('|')}`).join(' ') : 'subscription';
        add(topic, subscriber(t, p), 'sns_message', label, 'sns-subscription', line);
        if (isObj(p.RedrivePolicy)) add(topic, t.refOf(p.RedrivePolicy.deadLetterTargetArn), 'failure_to_dlq', 'undeliverable messages', 'sns-redrive-policy', t.line(p, 'RedrivePolicy'));
        break;
      }
      case 'AWS::SQS::Queue': {
        const rp = typeof p.RedrivePolicy === 'string' ? (() => { try { return JSON.parse(p.RedrivePolicy) as Json; } catch { return null; } })() : p.RedrivePolicy;
        if (isObj(rp)) add(self(id), t.refOf(rp.deadLetterTargetArn), 'failure_to_dlq', rp.maxReceiveCount !== undefined ? `after ${t.str(rp.maxReceiveCount)} receives` : 'redrive', 'sqs-redrive-policy', t.line(p, 'RedrivePolicy'));
        break;
      }
      case 'AWS::Serverless::StateMachine': case 'AWS::StepFunctions::StateMachine': {
        if (r.Type === 'AWS::Serverless::StateMachine') samEvents(id, p.Events);
        const d = definitionOf(t, id);
        if ('gap' in d) { gaps.push({ line, text: `${id}: ${d.gap}` }); break; }
        for (const task of tasks(d, t)) {
          if (!task.target) { gaps.push({ line: task.line, text: `${id}: task ${task.path} calls ${task.resource ?? 'an unknown resource'} with a target the extractor cannot resolve` }); continue; }
          add(self(id), task.target, task.kind ?? 'invocation_or_api_call', `task ${task.name}`, 'sfn-task', task.line, undefined, task.evidence);
        }
        break;
      }
    }
  }

  const list = [...out.values()];
  for (const l of list) l.edge = { from: l.from.id, to: l.to.id, kind: l.kind, ...(l.label ? { label: l.label } : {}), confidence: 'declared', ...(l.attrs ? { attrs: l.attrs } : {}), evidence: l.evidence };
  const ext = new Map<string, ExternalEnd>();
  for (const l of list) for (const e of [l.from, l.to]) {
    if (ext.has(e.id) || !(e.external || !e.logical_id || (!t.resources[e.logical_id] && !t.implicit.has(e.logical_id)))) continue;
    // evidence: the line that names the endpoint, else the link's own (which can be in a state machine definition file)
    ext.set(e.id, { ...e, node: externalNode(e, e.line ? t.evidence(e.line) : l.evidence[0]!, t.stack) });
  }
  return { template: t.path, repo: t.repo.repo, ...(t.repo.commit ? { commit: t.repo.commit } : {}), links: list, external: [...ext.values()], gaps };
}

function subscriber(t: Template, s: Obj): End | null {
  const protocol = t.str(s.Protocol) ?? '';
  if (['lambda', 'sqs', 'firehose'].includes(protocol)) return t.refOf(s.Endpoint);
  // email addresses, phone numbers and URLs are not copied into the graph; one node per protocol and stack
  const what = `${protocol || 'unknown'} subscriber`;
  return external(what, undefined, { key: `external:${slug(what).replace(/_/g, '-')}:${t.stack}`, resource: { provider: 'external', type: what, stack: t.stack }, line: t.lines.of(s, 'Protocol') ?? t.line(s) });
}
