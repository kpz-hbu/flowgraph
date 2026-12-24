// Extractor tools: read CloudFormation and SAM templates and handler code as data, never run them.
export { catalogue } from './catalogue.ts';
export { guide } from './guide.ts';
export { Template, repoFor, resolveExport, snake, type End, type Evidence, type ExportEntry } from './template.ts';
export { scan, type ScanReport } from './scan.ts';
export { resources, type ResourcesReport } from './resources.ts';
export { links } from './links.ts';
export { access, parseCodeMap, type AccessReport, type CodeMap } from './access.ts';
export { codeRefs } from './code-refs.ts';
export { plugins, type CodePlugin, type SdkCall } from './code/index.ts';
export { sfn } from './sfn.ts';
export { merge } from './merge.ts';
export { coverage } from './coverage.ts';
export { diff } from './diff.ts';
