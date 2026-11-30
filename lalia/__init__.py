"""Lalia: Your Voice. Your Local Store — server package.

    browser ─► routes (blueprints) ─► services (business rules) ─► repositories (SQL) ─► SQLite
    inventory software export ─► services/inventory_sync ─┘

create_app(config) builds the Flask app: settings, logging, database + migrations + demo seed,
security (API keys, session + CSRF, CORS), rate limits, blueprints and JSON error handlers.
"""
import logging
import mimetypes
import os

from flask import Flask

__version__ = '1.0.0'
log = logging.getLogger('lalia')


def create_app(overrides=None):
    from dotenv import load_dotenv
    load_dotenv()

    from . import config as config_mod
    from . import db, errors, limits, observability, security
    from .routes import api_admin, api_inventory, api_resources, api_speech, api_state, pages, webhooks
    from .services import inventory_sync
    from .services import state as state_service

    # Windows registries sometimes map .js to text/plain, which breaks ES modules.
    mimetypes.add_type('application/javascript', '.js')
    mimetypes.add_type('text/css', '.css')
    mimetypes.add_type('image/svg+xml', '.svg')

    root = config_mod.ROOT
    app = Flask(__name__, root_path=os.path.join(root, 'lalia'),
                template_folder=os.path.join(root, 'templates'), static_folder=os.path.join(root, 'static'))
    cfg = config_mod.load(overrides)
    app.config.update(cfg)
    app.config['DATABASE_PATH'] = config_mod.database_path(cfg['DATABASE_URL'])
    app.config['SESSION_COOKIE_SAMESITE'] = 'Lax'
    app.config['SESSION_COOKIE_HTTPONLY'] = True
    app.config['RATELIMIT_ENABLED'] = cfg['RATE_LIMIT_ENABLED']
    app.config['RATELIMIT_STORAGE_URI'] = cfg['RATE_LIMIT_STORAGE']
    app.config['RATELIMIT_HEADERS_ENABLED'] = True
    app.json.ensure_ascii = False
    app.json.sort_keys = False
    if cfg['TRUST_PROXY']:
        from werkzeug.middleware.proxy_fix import ProxyFix
        app.wsgi_app = ProxyFix(app.wsgi_app, x_for=1, x_proto=1)

    observability.init_app(app)
    security.init_app(app)
    limits.limiter.init_app(app)
    errors.register(app)
    app.teardown_appcontext(db.close_db)

    for bp in (pages.bp, api_state.bp, api_resources.bp, api_inventory.bp, api_speech.bp, api_speech.legacy,
               api_admin.bp, webhooks.bp, webhooks.legacy):
        app.register_blueprint(bp)

    # Database: migrations, then the demo seed on first run.
    conn = db.connect(app.config['DATABASE_PATH'])
    try:
        applied = db.migrate(conn)
        if applied:
            log.info('database migrated', extra={'fields': {'applied': applied}})
        if state_service.ensure_seeded(conn, cfg['SEED_DIR'], cfg['SHOP_UTC_OFFSET_MINUTES']):
            log.info('demo data seeded')
    finally:
        conn.close()

    inventory_sync.start_scheduler(app)
    return app
