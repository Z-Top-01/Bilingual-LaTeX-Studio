import {test} from 'node:test';
import {strict as assert} from 'node:assert';
import {secretForEndpoint} from '../src/host/secrets';
test('secrets bind exactly to endpoint, normalize trailing slash and never collide across hosts or paths',()=>{
 assert.equal(secretForEndpoint('https://api.example.org/v1/'),secretForEndpoint('https://api.example.org/v1'));
 assert.notEqual(secretForEndpoint('https://api.example.org/v1'),secretForEndpoint('https://api.other.org/v1'));
 assert.notEqual(secretForEndpoint('https://api.example.org/v1'),secretForEndpoint('https://api.example.org/v2'));
 assert.match(secretForEndpoint('https://api.example.org/v1'),/^bilingualStudio\.apiKey\.[0-9a-f]{64}$/);
});
