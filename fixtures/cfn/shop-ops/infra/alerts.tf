# Fixture Terraform file: not CloudFormation, so flowgraph lists it as unsupported.
resource "aws_sns_topic" "alerts" {
  name = "shop-alerts"
}
