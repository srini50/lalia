"""Lalia: Your Voice. Your Local Store — entry point.

The server lives in the lalia/ package (create_app factory). This module only exposes
`app` for gunicorn ("app:app") and the tests, and runs the development server.
"""
import os

from lalia import create_app

app = create_app()

if __name__ == '__main__':
    app.run(debug=True, port=int(os.environ.get('PORT', 5000)))
