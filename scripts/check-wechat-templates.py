"""Optional: verify templates using locally installed WeChat DevTools compilers.
Run from project root with python3 scripts/check-wechat-templates.py.
Does not upload code, start the IDE, or change user settings.
"""
from pathlib import Path
import subprocess
import sys
import tempfile
project = Path(__file__).resolve().parents[1]
compiler_dir = Path('/Applications/wechatwebdevtools.app/Contents/Resources/app.asar.unpacked/node_modules/wcc-exec')
if not (compiler_dir / 'wcc').exists():
    print('Local WeChat compilers not found; use WeChat DevTools to compile.')
    sys.exit(1)
with tempfile.TemporaryDirectory(prefix='yizhiyoumao-check-') as temp:
    for compiler, extension in [('wcc', '.wxml'), ('wcsc', '.wxss')]:
        mp = project / 'miniprogram'
        files = sorted(str(p.relative_to(mp)) for p in mp.rglob('*' + extension))
        result = subprocess.run([str(compiler_dir / compiler), '-o', str(Path(temp) / (compiler + '.js'))] + files, cwd=mp, capture_output=True, text=True)
        print(compiler, 'files:', len(files), 'exit:', result.returncode)
        if result.stderr:
            print(result.stderr)
        if result.returncode:
            sys.exit(result.returncode)
