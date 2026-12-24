import os

from shoplib_ddb.helpers import TableHelper


class OrdersTable(TableHelper):
    pass


def orders_table() -> OrdersTable:
    return OrdersTable(table_name=os.environ["ORDERS_TABLE"])
