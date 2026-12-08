// Stage ONLY non-personal LaTeX assets (class file + fonts) for the installer. Never CVs or letters.
import fs from 'node:fs'; import path from 'node:path'
const src = path.resolve('..', 'cover_letters'), dst = path.resolve('build', 'templates', 'cover_letters')
fs.rmSync(path.resolve('build', 'templates'), { recursive: true, force: true }); fs.mkdirSync(dst, { recursive: true })
fs.copyFileSync(path.join(src, 'cover.cls'), path.join(dst, 'cover.cls'))
if (fs.existsSync(path.join(src, 'OpenFonts'))) fs.cpSync(path.join(src, 'OpenFonts'), path.join(dst, 'OpenFonts'), { recursive: true })
console.log('staged', fs.readdirSync(dst))
