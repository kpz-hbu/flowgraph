# Fixture CDK app with no synthesized output committed: flowgraph lists it as a gap.
import aws_cdk as cdk
from reports_stack import ReportsStack

app = cdk.App()
ReportsStack(app, "ShopReportsStack")
app.synth()
