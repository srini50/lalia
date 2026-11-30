"""Customers, their complaints, the notify list (restock / enquiry) and chat sessions."""
from .base import DocRepository, ms

customers = DocRepository('customers', 'customer', columns={
    'name': lambda d: d.get('name'),
    'kind': lambda d: d.get('kind'),
    'phone': lambda d: d.get('phone'),
}, filters={'kind': 'kind'})

complaints = DocRepository('complaints', 'complaint', columns={
    'customer_id': lambda d: d.get('customerId'),
    'order_id': lambda d: d.get('orderId'),
    'status': lambda d: d.get('status'),
    'ts': lambda d: ms(d.get('ts')),
}, filters={'customer_id': 'customer_id', 'status': 'status'})

notify_list = DocRepository('notify_list', 'notify', columns={
    'kind': lambda d: d.get('kind'),
    'customer_id': lambda d: d.get('customerId'),
    'product_id': lambda d: d.get('productId'),
    'ts': lambda d: ms(d.get('ts')),
})

chat_sessions = DocRepository('chat_sessions', 'chat_session')
