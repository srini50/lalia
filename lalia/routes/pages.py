"""The five pages and the browser test pages. Opening a page starts the shop's UI session."""
import os

from flask import Blueprint, abort, current_app, render_template, send_from_directory

from ..security import start_ui_session

bp = Blueprint('pages', __name__)

PAGES = {
    'vendor': {'path': '/', 'template': 'vendor_desk.html', 'title': 'Vendor Desk'},
    'customer': {'path': '/customer', 'template': 'customer.html', 'title': 'Customer Chat'},
    'orders': {'path': '/orders', 'template': 'orders.html', 'title': 'Orders'},
    'negotiations': {'path': '/negotiations', 'template': 'negotiations.html', 'title': 'Negotiations'},
    'credit': {'path': '/credit-book', 'template': 'credit_book.html', 'title': 'Credit Book'},
}
NAV = [
    ('vendor', 'Vendor Desk', 'truck'),
    ('customer', 'Customer Chat', 'chat-heart'),
    ('orders', 'Orders', 'bag-check'),
    ('negotiations', 'Negotiations', 'arrow-left-right'),
    ('credit', 'Credit Book', 'journal-text'),
]


def page(key):
    start_ui_session()
    meta = PAGES[key]
    return render_template(meta['template'], page=key, title=meta['title'], nav=NAV, pages=PAGES)


@bp.route('/')
@bp.route('/vendor-desk')
def vendor_desk():
    return page('vendor')


@bp.route('/customer')
def customer():
    return page('customer')


@bp.route('/orders')
def orders():
    return page('orders')


@bp.route('/negotiations')
def negotiations():
    return page('negotiations')


@bp.route('/credit-book')
def credit_book():
    return page('credit')


@bp.route('/tests/<path:name>')
def tests(name):
    """Browser test pages (engine checks and UI walkthroughs)."""
    if not name.endswith('.html'):
        abort(404)
    start_ui_session()
    return send_from_directory(os.path.join(os.path.dirname(current_app.root_path), 'tests'), name)


@bp.route('/favicon.ico')
def favicon():
    return send_from_directory(os.path.join(current_app.static_folder, 'img'), 'favicon.svg', mimetype='image/svg+xml')
