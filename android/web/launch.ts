import '../../src/renderer/styles.css';
import './mobile.css';

try {
  await import('./entry');
  if (!new URLSearchParams(location.search).has('background')) await import('../../src/renderer/main');
} catch (error) {
  document.getElementById('root')!.textContent = 'Could not open the archive. ' + (error instanceof Error ? error.message : String(error));
}
