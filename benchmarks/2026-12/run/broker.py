"""The only way out of a run. It is a container of its own that stands in for api.openai.com and puts
the key in, so that the key is never where a model's commands run. It lets through what the two
runners ask for and nothing else, and only for who has the pass of this run."""
import http.server, os, ssl, subprocess, urllib.error, urllib.request

KEY, PASS = os.environ.pop('OPENAI_API_KEY'), os.environ.pop('PASS')
ALLOWED = {('POST', '/v1/responses'), ('POST', '/v1/chat/completions'), ('GET', '/v1/models')}


class Broker(http.server.BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def answer(self, status, headers, parts):
        self.send_response(status)
        for name, value in headers:
            if name.lower() not in ('connection', 'content-length', 'transfer-encoding', 'date', 'server', 'set-cookie'):
                self.send_header(name, value)
        self.send_header('Transfer-Encoding', 'chunked')
        self.end_headers()
        for part in parts:  # as it comes, since the answers are streamed
            self.wfile.write(b'%x\r\n%s\r\n' % (len(part), part))
            self.wfile.flush()
        self.wfile.write(b'0\r\n\r\n')

    def refuse(self, status, why):
        self.answer(status, [('Content-Type', 'application/json')], [b'{"error":{"message":"%s"}}' % why.encode()])

    def handle_one(self):
        body = self.rfile.read(int(self.headers.get('Content-Length') or 0))
        if self.headers.get('Authorization') != f'Bearer {PASS}':
            return self.refuse(403, 'Not for you.')
        if (self.command, self.path) not in ALLOWED:
            print('refused', self.command, self.path, flush=True)
            return self.refuse(403, 'Only what the runners need goes through here.')
        asked = urllib.request.Request('https://api.openai.com' + self.path, body or None, method=self.command, headers={
            'Authorization': f'Bearer {KEY}', 'Content-Type': 'application/json', 'Accept': self.headers.get('Accept', '*/*'), 'User-Agent': 'benchmark'})
        try:
            got = urllib.request.urlopen(asked, timeout=600)
        except urllib.error.HTTPError as e:
            got = e
        except Exception as e:
            return self.refuse(502, f'OpenAI could not be reached: {type(e).__name__}.')
        if got.status == 401:  # its words would show a part of the key
            return self.refuse(401, 'OpenAI does not take this key.')
        self.answer(got.status, got.headers.items(), iter(lambda: got.read1(65536), b''))

    do_GET = do_POST = do_PUT = do_PATCH = do_DELETE = do_HEAD = handle_one
    log_message = lambda *_: None


subprocess.run(['openssl', 'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-keyout', '/tmp/tls.key', '-out', '/tmp/tls.crt', '-subj', '/CN=api.openai.com',
                '-addext', 'subjectAltName=DNS:api.openai.com', '-addext', 'basicConstraints=critical,CA:TRUE'], check=True, capture_output=True)
server = http.server.ThreadingHTTPServer(('0.0.0.0', 443), Broker)
tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
tls.minimum_version = ssl.TLSVersion.TLSv1_2
tls.load_cert_chain('/tmp/tls.crt', '/tmp/tls.key')
server.socket = tls.wrap_socket(server.socket, server_side=True)
os.replace('/tmp/tls.crt', '/tmp/ready.crt')
server.serve_forever()
