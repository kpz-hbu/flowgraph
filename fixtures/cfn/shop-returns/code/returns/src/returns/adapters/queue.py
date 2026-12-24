import os

from shoplib_sqs import QueueHelper


def returns_queue():
    return QueueHelper(queue_url=os.environ["RETURNS_QUEUE_URL"])
