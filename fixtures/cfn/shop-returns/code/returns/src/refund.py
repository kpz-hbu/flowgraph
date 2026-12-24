from returns.adapters.orders import orders_table


def handler(event, context):
    orders_table().update(event["order_id"], refunded=True)
