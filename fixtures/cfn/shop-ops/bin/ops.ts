// Fixture CDK app. flowgraph never runs it; it reads the committed cdk.out instead.
import { App } from 'aws-cdk-lib';
import { ShopOpsStack } from '../lib/ops-stack';
new ShopOpsStack(new App(), 'ShopOpsStack');
