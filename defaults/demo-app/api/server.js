// Tiny demo API: node api/server.js → http://127.0.0.1:3001/hello
const http = require('node:http');
http.createServer((req, res) => {
  res.setHeader('access-control-allow-origin', '*');
  if (req.url === '/hello') return res.end(JSON.stringify({ message: 'Hello from the API' }));
  res.statusCode = 404; res.end();
}).listen(3001, '127.0.0.1', () => console.log('API on http://127.0.0.1:3001'));
