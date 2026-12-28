"""Edit fixed synthetic cases through two fresh, invisible LibreOffice sessions."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import time
import uuid

import uno
from com.sun.star.beans import PropertyValue

if os.environ.get('RUNNER_ENVIRONMENT') != 'github-hosted' or os.environ.get('RUNNER_OS') != 'Linux':
    raise RuntimeError('This test requires an isolated GitHub-hosted Linux runner.')
root = Path.cwd()
if not root.name.startswith('fw-transfer-') or root.parent != Path(os.environ['RUNNER_TEMP']).resolve():
    raise RuntimeError('Unexpected fixture folder.')
phase = sys.argv[1]
if phase not in ('edit', 'reopen'):
    raise ValueError(phase)
changes = {'fraction':('3','7'), 'subsup':('2','7'), 'sum':('2','7'),
           'function':('b','c'), 'styled':('v','w'), 'padded':('r','s'), 'units':('42','47')}


def properties(**pairs):
    result = []
    for name, value in pairs.items():
        prop = PropertyValue()
        prop.Name, prop.Value = name, value
        result.append(prop)
    return tuple(result)


def formula(document, writing):
    if writing:
        items = document.getEmbeddedObjects()
        names = items.getElementNames()
        if len(names) != 1:
            raise RuntimeError('Expected exactly one embedded formula')
        obj = items.getByName(names[0])
        # The Writer frame wraps the native Math document.
        document = obj.Model
        if not document:
            raise RuntimeError('No formula model in the generated Writer frame')
    if not document.supportsService('com.sun.star.formula.FormulaProperties'):
        raise RuntimeError('Expected a Math formula')
    return document


def convert(desktop, name, writing):
    original = root / (name + ('.docx' if writing else '.mml'))
    edited = root / 'native' / (name + ('.docx' if writing else '.odf'))
    source = original if phase == 'edit' else edited
    if not source.is_file():
        return {'result': 'unavailable'}
    options = dict(Hidden=True, Silent=True, MacroExecutionMode=0, UpdateDocMode=0, ReadOnly=False)
    if source.suffix == '.mml':
        options['FilterName'] = 'MathML XML (Math)'
    doc = desktop.loadComponentFromURL(source.as_uri(), '_blank', 0, properties(**options))
    if not doc:
        raise RuntimeError('Document did not open')
    try:
        model = formula(doc, writing)
        text = model.Formula
        old, new = changes[name]
        if phase == 'edit':
            matches = list(re.finditer(r'(?<![A-Za-z0-9])'+old+r'(?![A-Za-z0-9])', text))
            # A bold v may be exported as a mathematical bold Unicode v.
            styled = name == 'styled' and (len(matches) == 2 or
                                          (len(matches) == 1 and '𝐯' in text and text.index('𝐯') < matches[0].start()))
            if not (styled or (name != 'styled' and len(matches) == 1)):
                return {'result':'ambiguous','starmath':text}
            span = matches[-1]
            changed = text[:span.start()]+new+text[span.end():]
            model.Formula = changed
            if model.Formula != changed:
                return {'result':'normalized','starmath':model.Formula}
            doc.setModified(True)
            target = 'Office Open XML Text' if writing else 'math8'
            doc.storeAsURL(edited.as_uri(), properties(FilterName=target))
            return {'result':'edited','starmath':changed}
        output = root / 'returned' / (name + ('.docx' if writing else '.mml'))
        if writing:
            output.write_bytes(edited.read_bytes())
        else:
            doc.storeToURL(output.as_uri(), properties(FilterName='MathML XML (Math)'))
        return {'result':'reopened','starmath':text}
    finally:
        doc.close(True)


pipe = 'fw' + uuid.uuid4().hex
endpoint = 'pipe,name='+pipe+';urp;StarOffice.ComponentContext'
process = subprocess.Popen(['libreoffice', '-env:UserInstallation='+(root/('profile-'+phase)).as_uri(),
                            '--headless', '--nologo', '--norestore', '--nodefault', '--accept='+endpoint],
                           stdout=subprocess.DEVNULL, env={**os.environ,'SAL_USE_VCLPLUGIN':'svp'})
desktop = None
try:
    local = uno.getComponentContext()
    resolver = local.ServiceManager.createInstanceWithContext('com.sun.star.bridge.UnoUrlResolver', local)
    for _ in range(120):
        try:
            ctx = resolver.resolve('uno:'+endpoint)
            break
        except Exception:
            if process.poll() is not None:
                raise RuntimeError('Headless office exited before connection')
            time.sleep(.25)
    else:
        raise TimeoutError('No local UNO connection')
    desktop = ctx.ServiceManager.createInstanceWithContext('com.sun.star.frame.Desktop',ctx)
    report = {}
    changes['padded-writer'] = changes['padded']
    for case in changes:
        for writing in (False,True):
            if not writing and case == 'padded-writer':
                continue
            label = ('Writer/' if writing else 'Math/')+case
            try:
                result = convert(desktop,case,writing)
            except Exception as error:
                result = {'result':'failure','error':type(error).__name__}
                if type(error) in (RuntimeError, AttributeError):
                    result['reason'] = str(error).replace(str(root),'[fixture]')[:120]
            report[label] = result
            print(phase, label, json.dumps(result,ensure_ascii=False),flush=True)
    (root/(phase+'.json')).write_text(json.dumps(report),encoding='utf-8')
finally:
    if desktop:
        desktop.terminate()
    try:
        process.wait(timeout=12)
    except subprocess.TimeoutExpired:
        process.terminate()
        process.wait(timeout=10)
