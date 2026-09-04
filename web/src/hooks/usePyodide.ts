import { useState, useCallback, useRef } from 'react';

export function usePyodide() {
  const [isLoaded, setIsLoaded] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const pyodideRef = useRef<any>(null);

  const loadPyodide = useCallback(async () => {
    if (pyodideRef.current) return pyodideRef.current;
    if (isLoading) {
      // wait until loaded
      while (!pyodideRef.current) {
         await new Promise(r => setTimeout(r, 100));
      }
      return pyodideRef.current;
    }
    
    setIsLoading(true);
    // Load script dynamically
    await new Promise<void>((resolve, reject) => {
      if (document.querySelector('script[src="https://cdn.jsdelivr.net/pyodide/v0.25.1/full/pyodide.js"]')) {
        resolve();
        return;
      }
      const script = document.createElement('script');
      script.src = 'https://cdn.jsdelivr.net/pyodide/v0.25.1/full/pyodide.js';
      script.onload = () => resolve();
      script.onerror = reject;
      document.head.appendChild(script);
    });

    try {
      const pyodide = await (window as any).loadPyodide();
      pyodideRef.current = pyodide;
      setIsLoaded(true);
      return pyodide;
    } finally {
      setIsLoading(false);
    }
  }, [isLoading]);

  return { loadPyodide, isLoaded, isLoading };
}
