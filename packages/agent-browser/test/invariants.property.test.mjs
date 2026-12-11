import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import test from 'node:test'
import fc from 'fast-check'
import { c } from 'tar'
import { createBrowserInstaller } from '../dist/install.js'

const name = 'agent-browser-win32-x64.exe'
const native = Buffer.from('native executable fixture')

async function fixture(t, files = { [`package/bin/${name}`]: native }) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-browser-invariants-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const source = join(root, 'source')
  await mkdir(source)
  for (const [path, body] of Object.entries(files)) {
    await mkdir(dirname(join(source, path)), { recursive: true })
    await writeFile(join(source, path), body)
  }
  const archive = join(root, 'fixture.tgz')
  await c({ gzip: true, cwd: source, file: archive }, Object.keys(files))
  const bytes = await readFile(archive)
  const integrity = createHash('sha512').update(bytes).digest('base64')
  return { bytes, integrity, directory: join(root, 'cache') }
}

const signal = () => new AbortController().signal
const stagingLeft = async (directory) =>
  (await readdir(directory).catch(() => [])).some((entry) => entry.startsWith('.staging-'))

await test('지원 플랫폼·아키텍처 조합만 이름을 만들고 Windows arm64는 x64 실행 파일을 고른다', async (t) => {
  const platforms = ['darwin', 'linux', 'win32', 'freebsd', 'android', '']
  const arches = ['x64', 'arm64', 'ia32', 'arm', '']
  for (const platform of platforms) {
    for (const arch of arches) {
      const supported = ['darwin', 'linux', 'win32'].includes(platform) && ['x64', 'arm64'].includes(arch)
      const create = () => createBrowserInstaller({ platform, arch, directory: '/tmp/unused' })
      if (!supported) {
        assert.throws(create, /Unsupported agent-browser platform/u, `${platform}-${arch}`)
        continue
      }
      assert.equal(typeof create(), 'function', `${platform}-${arch}`)
    }
  }

  const f = await fixture(t)
  const installed = await createBrowserInstaller({
    directory: f.directory,
    platform: 'win32',
    arch: 'arm64',
    integrity: f.integrity,
    fetch: async () => new Response(f.bytes),
  })(signal())
  assert.equal(basename(installed), name)
  assert.deepEqual(await readFile(installed), native)
})

await test('무결성 값은 sha512 base64 형식일 때만 허용한다', () => {
  const valid = [
    'A'.repeat(86) + '==',
    createHash('sha512').update('x').digest('base64'),
    'sha512-' + createHash('sha512').update('y').digest('base64'),
  ]
  const fixtures = valid.map((integrity) => ({ integrity, ok: true }))
  const arbitrary = (integrity) => ({
    integrity,
    ok: /^[A-Za-z0-9+/]{86}==$/.test(integrity.replace(/^sha512-/, '')),
  })
  fc.assert(
    fc.property(fc.string(), (integrity) => {
      const { ok } = arbitrary(integrity)
      const create = () =>
        createBrowserInstaller({ directory: '/tmp/unused', platform: 'win32', arch: 'x64', integrity })
      if (ok) assert.equal(typeof create(), 'function', integrity)
      else assert.throws(create, /Invalid agent-browser SHA-512 integrity/u, integrity)
    }),
    { numRuns: 300 }
  )
  for (const { integrity } of fixtures) {
    assert.equal(
      typeof createBrowserInstaller({ directory: '/tmp/unused', platform: 'win32', arch: 'x64', integrity }),
      'function'
    )
  }
})

await test('sha512 접두사의 유무는 같은 캐시 경로를 가리키고 재다운로드하지 않는다', async (t) => {
  const f = await fixture(t)
  const options = { directory: f.directory, platform: 'win32', arch: 'x64' }
  const plain = await createBrowserInstaller({
    ...options,
    integrity: f.integrity,
    fetch: async () => new Response(f.bytes),
  })(signal())
  let downloads = 0
  const prefixed = await createBrowserInstaller({
    ...options,
    integrity: `sha512-${f.integrity}`,
    fetch: async () => {
      downloads++
      return new Response(f.bytes)
    },
  })(signal())
  assert.equal(prefixed, plain)
  assert.equal(downloads, 0)
})

await test('같은 무결성의 반복 설치와 동시 설치는 한 경로와 한 번의 다운로드를 공유한다', async (t) => {
  const f = await fixture(t)
  let downloads = 0
  const options = {
    directory: f.directory,
    platform: 'win32',
    arch: 'x64',
    integrity: f.integrity,
    fetch: async () => {
      downloads++
      await new Promise((resolve) => setTimeout(resolve, 5))
      return new Response(f.bytes)
    },
  }
  const installers = [createBrowserInstaller(options), createBrowserInstaller(options)]
  const paths = await Promise.all([
    installers[0](signal()),
    installers[0](signal()),
    installers[1](signal()),
    installers[1](signal()),
  ])
  assert.equal(new Set(paths).size, 1)
  assert.equal(downloads, 1)
  assert.equal(await installers[0](signal()), paths[0])
  assert.equal(downloads, 1)
})

await test('어떤 실패 뒤에도 staging 디렉터리를 남기지 않고 다음 설치가 성공한다', async (t) => {
  const failure = fc.constantFrom(
    { label: 'HTTP 실패', fetch: async () => new Response('unavailable', { status: 503 }), pattern: /HTTP 503/u },
    {
      label: '무결성 불일치',
      fetch: async () => new Response(Buffer.from('not a tar')),
      pattern: /integrity mismatch/u,
    },
    {
      label: '잘린 스트림',
      fetch: async () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(Buffer.from('partial'))
              controller.error(new Error('interrupted stream'))
            },
          })
        ),
      pattern: /interrupted stream/u,
    }
  )
  await fc.assert(
    fc.asyncProperty(failure, async (mode) => {
      const f = await fixture(t)
      const install = createBrowserInstaller({
        directory: f.directory,
        platform: 'win32',
        arch: 'x64',
        integrity: f.integrity,
        fetch: mode.fetch,
      })
      await assert.rejects(install(signal()), mode.pattern, mode.label)
      assert.equal(await stagingLeft(f.directory), false, mode.label)
      assert.deepEqual(await readdir(f.directory), [], mode.label)
      const recovered = await createBrowserInstaller({
        directory: f.directory,
        platform: 'win32',
        arch: 'x64',
        integrity: f.integrity,
        fetch: async () => new Response(f.bytes),
      })(signal())
      assert.deepEqual(await readFile(recovered), native)
    }),
    { numRuns: 3 }
  )
})
