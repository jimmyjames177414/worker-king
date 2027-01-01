import { describe, it, expect } from 'vitest';
import { completeHttpUrl } from './url.js';

describe('completeHttpUrl', () => {
  it('puts http:// in front when it is missing', () => {
    expect(completeHttpUrl('127.0.0.1:8080')).toBe('http://127.0.0.1:8080');
    expect(completeHttpUrl('localhost:8080/')).toBe('http://localhost:8080');
  });

  it('leaves a complete address as it is', () => {
    expect(completeHttpUrl(' http://127.0.0.1:8080/ ')).toBe('http://127.0.0.1:8080');
    expect(completeHttpUrl('https://board.example/team')).toBe('https://board.example/team');
  });

  it('refuses what is no web address', () => {
    for (const typed of ['', 'my dashboard', 'ftp://127.0.0.1', 'http://', '127.0.0.1:port']) {
      expect(completeHttpUrl(typed)).toBeUndefined();
    }
  });
});
