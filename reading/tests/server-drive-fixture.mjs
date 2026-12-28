import {generateKeyPairSync} from 'node:crypto';

// 只使用这里生成的账号、临时密钥和虚构文件。所有请求由本地函数接收。
const {privateKey, publicKey} = generateKeyPairSync('rsa', {modulusLength: 2048});
export const ownerId = 'synthetic-owner';
export const config = {
  owner_id: ownerId, folder_id: 'synthetic_folder', type: 'service_account',
  client_email: 'books@synthetic.iam.gserviceaccount.com',
  private_key: privateKey.export({format: 'pem', type: 'pkcs8'}).toString()
};
export {publicKey};
export const sample = {
  id: 'synthetic_File_1', parents: [config.folder_id], name: '样书 - 甲.TXT', version: '8',
  mimeType: 'text/plain', size: '4', trashed: false, capabilities: {canDownload: true}
};

export function simulatedDrive() {
  const drive = {
    calls: [], tokens: [], pages: [{files: [sample]}], getFile: () => sample,
    root: () => ({id: config.folder_id, mimeType: 'application/vnd.google-apps.folder', trashed: false}),
    download: () => new Response('book'),
    grant: () => Response.json({access_token: 'fixture-only'}),
    async reply(request) {
      const url = new URL(request.url);
      const call = {url, method: request.method, authorization: request.headers.get('authorization')};
      drive.calls.push(call);
      if (url.href === 'https://oauth2.googleapis.com/token') {
        drive.tokens.push(new URLSearchParams(await request.text()));
        return drive.grant();
      }
      if (url.hostname === 'synthetic.googleusercontent.com') return new Response('book');
      if (url.origin !== 'https://www.googleapis.com') return new Response(null, {status: 404});
      const last = url.pathname.split('/').at(-1);
      if (last === 'files') {
        const index = Number(url.searchParams.get('pageToken') || 0);
        return Response.json(drive.pages[index]);
      }
      if (last === config.folder_id) return Response.json(drive.root());
      if (url.searchParams.get('alt') === 'media') return drive.download(last);
      return Response.json(drive.getFile(last));
    }
  };
  return drive;
}
