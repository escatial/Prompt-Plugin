
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import AdmZip from 'adm-zip';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const packageJson = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
const version = packageJson.version;
const distDir = path.join(__dirname, '..', 'dist');
const outputDir = path.join(__dirname, '..', 'releases');
const zipPath = path.join(outputDir, `Prompt-Sidebar-v${version}.zip`);

// 创建 releases 目录
if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, { recursive: true });
}

// 创建 ZIP
const zip = new AdmZip();
zip.addLocalFolder(distDir);

zip.writeZip(zipPath);

console.log(`✅ 打包完成！文件保存为: Prompt-Sidebar-v${version}.zip`);
console.log(`📂 文件位于: ${zipPath}`);

