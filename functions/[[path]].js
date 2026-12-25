// この口が書けるファイルの一覧。サーバーの discord-message-logger が書く物と同じ。
// 増やすときは、_routes.json にも読む住所を足す（ページは .html なし）。
import { createPort, htmlFile, jsonFile } from './_port.js';

const KB = 1024;
const page = htmlFile(256 * KB);

export const FILES = {
  'status.json': jsonFile(512 * KB, 'streamers'),
  'clips.json': jsonFile(2048 * KB, 'clips'),
  'socials.json': jsonFile(512 * KB, 'accounts'),
  'search-index.json': jsonFile(1024 * KB, 'entries'),
  'news.html': htmlFile(2048 * KB),
  'updates.html': htmlFile(1024 * KB),
  'commands.html': page,
  'guide.html': page,
  'terms.html': page,
  'job-crime.html': page,
  'job-doctor.html': page,
  'job-ems.html': page,
  'job-food.html': page,
  'job-mechanic.html': page,
  'job-pd.html': page,
  'rules-crime.html': page,
  'rules-doctor.html': page,
  'rules-ems.html': page,
  'rules-food.html': page,
  'rules-gang.html': page,
  'rules-general.html': page,
  'rules-mechanic.html': page,
  'rules-pd.html': page,
};

export const onRequest = createPort({ files: FILES });
