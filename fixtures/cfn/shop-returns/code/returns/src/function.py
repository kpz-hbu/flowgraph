from returns.adapters.orders import OrdersTable
from returns.adapters.queue import ReturnsQueue


def handler(event, context):
    order = OrdersTable().get(event["order_id"])
    ReturnsQueue().send(order)
