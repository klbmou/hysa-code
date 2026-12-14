export async function runJsCode(code: string, onLog: (text: string) => void): Promise<void> {
  return new Promise((resolve) => {
    const iframe = document.createElement('iframe');
    iframe.style.display = 'none';
    iframe.sandbox.add('allow-scripts');
    
    const html = `
      <!DOCTYPE html>
      <html>
      <head></head>
      <body>
        <script>
          const originalConsoleLog = console.log;
          const originalConsoleError = console.error;
          const originalConsoleWarn = console.warn;
          const originalConsoleInfo = console.info;
          
          function sendLog(type, args) {
            const mapped = args.map(a => {
              if (a === null) return 'null';
              if (a === undefined) return 'undefined';
              if (typeof a === 'object') {
                try {
                  return JSON.stringify(a, null, 2);
                } catch {
                  return String(a);
                }
              }
              return String(a);
            });
            parent.postMessage({ type: 'log', level: type, args: mapped }, '*');
          }

          console.log = (...args) => { sendLog('info', args); originalConsoleLog(...args); };
          console.error = (...args) => { sendLog('error', args); originalConsoleError(...args); };
          console.warn = (...args) => { sendLog('warn', args); originalConsoleWarn(...args); };
          console.info = (...args) => { sendLog('info', args); originalConsoleInfo(...args); };
          
          window.addEventListener('message', async (e) => {
            if (e.data.type === 'run') {
              try {
                const AsyncFunction = Object.getPrototypeOf(async function(){}).constructor;
                const fn = new AsyncFunction(e.data.code);
                await fn();
                parent.postMessage({ type: 'done' }, '*');
              } catch (err) {
                parent.postMessage({ type: 'log', level: 'error', args: [err.toString()] }, '*');
                parent.postMessage({ type: 'done' }, '*');
              }
            }
          });
        </script>
      </body>
      </html>
    `;
    
    iframe.srcdoc = html;
    document.body.appendChild(iframe);
    
    const listener = (e: MessageEvent) => {
      if (e.source !== iframe.contentWindow) return;
      if (e.data.type === 'log') {
        const text = e.data.args.join(' ') + '\\n';
        if (e.data.level === 'error') {
          onLog('\\x1b[31m' + text + '\\x1b[0m');
        } else if (e.data.level === 'warn') {
          onLog('\\x1b[33m' + text + '\\x1b[0m');
        } else {
          onLog(text);
        }
      } else if (e.data.type === 'done') {
        window.removeEventListener('message', listener);
        iframe.remove();
        resolve();
      }
    };
    window.addEventListener('message', listener);
    
    iframe.onload = () => {
      iframe.contentWindow?.postMessage({ type: 'run', code }, '*');
    };
  });
}
