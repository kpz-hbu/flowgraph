// JavaScript and TypeScript handlers using the AWS SDK v3: `new XCommand({...})` and aggregated clients (`new DynamoDB()`).
import { catalogue } from '../catalogue.ts';
import { balanced, lineAt, serviceOf, stripComments, type CodePlugin, type SdkCall } from './index.ts';

/** lib-dynamodb document commands use short names; the API operation is the long one. */
const DOC_COMMANDS: Record<string, string> = { Put: 'PutItem', Get: 'GetItem', Update: 'UpdateItem', Delete: 'DeleteItem', BatchGet: 'BatchGetItem', BatchWrite: 'BatchWriteItem', TransactWrite: 'TransactWriteItems', TransactGet: 'TransactGetItems' };
const AGGREGATED: Record<string, string> = { DynamoDB: 'dynamodb', S3: 's3', SQS: 'sqs', SNS: 'sns', EventBridge: 'eventbridge', Lambda: 'lambda', SFN: 'sfn', Kinesis: 'kinesis' };
const ENV = String.raw`process\.env(?:\.(\w+)|\[\s*['"](\w+)['"]\s*\])`;

export const javascript: CodePlugin = {
  id: 'js-aws-sdk-v3',
  runtimes: /^nodejs/,
  extensions: ['.js', '.mjs', '.cjs', '.ts', '.mts', '.cts'],
  scan(source: string): SdkCall[] {
    const text = stripComments(source, 'c');
    const imported = new Map<string, { service: string; name: string; pkg: string }>(); // local name -> service, imported name, package
    const importRe = /import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*['"]@aws-sdk\/([\w-]+)['"]|(?:const|let|var)\s*\{([^}]*)\}\s*=\s*require\(\s*['"]@aws-sdk\/([\w-]+)['"]\s*\)/g;
    for (const m of text.matchAll(importRe)) {
      const svc = serviceOf(m[2] ?? m[4]!);
      if (!svc) continue;
      for (const part of (m[1] ?? m[3]!).split(',')) {
        const [name, local] = part.trim().split(/\s+as\s+|\s*:\s*/).map(s => s.trim());
        if (name) imported.set(local || name, { service: svc, name, pkg: m[2] ?? m[4]! });
      }
    }
    const env = new Map<string, string>(), literal = new Map<string, string>();
    for (const m of text.matchAll(new RegExp(String.raw`(?:const|let|var)\s+(\w+)\s*=\s*${ENV}`, 'g'))) env.set(m[1]!, m[2] ?? m[3]!);
    for (const m of text.matchAll(/(?:const|let|var)\s*\{([^}]*)\}\s*=\s*process\.env\b/g))
      for (const part of m[1]!.split(',')) { const [name, local] = part.trim().split(/\s*:\s*/); if (name) env.set((local || name).split('=')[0]!.trim(), name.trim()); }
    for (const m of text.matchAll(/(?:const|let|var)\s+(\w+)\s*=\s*(['"`])([^'"`$\n]+)\2/g)) literal.set(m[1]!, m[3]!);
    const resolveExpr = (expr: string) => {
      const e = expr.trim().replace(/[!]+$/, '');
      const em = new RegExp(ENV).exec(e);
      const fromEnv = em ? em[1] ?? em[2] : env.get(e.split(/\s*(?:\?\?|\|\|)\s*/)[0]!);
      const lit = /^(['"`])([^'"`$]+)\1$/.exec(e)?.[2] ?? literal.get(e);
      return { expr: e, ...(fromEnv ? { env: fromEnv } : {}), ...(lit ? { literal: lit } : {}) };
    };
    const findParam = (svc: string, args: string): SdkCall['resource'] => {
      for (const param of catalogue.sdk[svc]?.params ?? []) {
        const pm = new RegExp(String.raw`\b${param}\b\s*(:\s*)?`).exec(args);
        if (!pm) continue;
        if (!pm[1]) return { param, ...resolveExpr(param) }; // shorthand { TableName }
        const rest = args.slice(pm.index + pm[0].length);
        const expr = /^(process\.env(?:\.\w+|\[[^\]]*\])!?|(['"`])[^'"`]*\2|[\w.]+!?)/.exec(rest)?.[0] ?? rest.split(/[,}\n]/)[0]!;
        return { param, ...resolveExpr(expr) };
      }
      return null;
    };
    const calls: SdkCall[] = [];
    // new PutItemCommand({...})
    for (const m of text.matchAll(/new\s+(\w+)Command\s*\(/g)) {
      const imp = imported.get(m[1]! + 'Command');
      if (!imp) continue;
      const short = imp.name.replace(/Command$/, '');
      const operation = imp.pkg === 'lib-dynamodb' ? DOC_COMMANDS[short] ?? short : short;
      const args = balanced(text, m.index! + m[0].length - 1);
      calls.push({ line: lineAt(text, m.index!), service: imp.service, operation, client: m[1]! + 'Command', resource: findParam(imp.service, args) });
    }
    // const db = new DynamoDB({}); await db.putItem({...})
    const aggregated = new Map<string, string>();
    for (const m of text.matchAll(/(?:const|let|var)\s+(\w+)\s*=\s*new\s+(\w+)\s*\(/g)) {
      const imp = imported.get(m[2]!);
      if (imp && AGGREGATED[imp.name]) aggregated.set(m[1]!, imp.service);
    }
    for (const m of text.matchAll(/\b(\w+)\.([a-z]\w*)\s*\(/g)) {
      const svc = aggregated.get(m[1]!);
      if (!svc || ['send', 'destroy', 'middlewareStack', 'config'].includes(m[2]!)) continue;
      const args = balanced(text, m.index! + m[0].length - 1);
      calls.push({ line: lineAt(text, m.index!), service: svc, operation: m[2]![0]!.toUpperCase() + m[2]!.slice(1), client: m[1]!, resource: findParam(svc, args) });
    }
    return calls.sort((a, b) => a.line - b.line);
  },
};
