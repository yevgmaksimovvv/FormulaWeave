// File handles and streams live entirely in memory. A held promise can
// complete in any order, including after another dialog has taken focus.
export function setupPicker() {
  // Isolate file-picker rollback from automatic draft writes in this fixture.
  localStorage.setItem('fw.draft1.off', '1');
  const requests = [];
  let next = 0;
  window.picker = {
    requests,
    plan(options) {
      const index = requests.length;
      requests.push({...options, steps:[]});
      return index;
    },
  };
  async function step(request, name) {
    request.steps.push(name);
    if (request.hold === name) await new Promise(resolve=>{request.release=resolve;});
    if (request.cancel === name) throw new DOMException('private-path','AbortError');
    if (request.fail === name) throw Error('private-path');
  }

  window.showOpenFilePicker = async options => {
    const request = requests[next++];
    request.options = options;
    await step(request,'open');
    return [{async getFile() {
      await step(request,'get');
      const file = new File([request.text],request.name || 'source.tex');
      const read = file.arrayBuffer.bind(file);
      file.arrayBuffer = async () => {
        await step(request,'read');
        return read();
      };
      return file;
    }}];
  };
  window.showSaveFilePicker = async options => {
    const request = requests[next++];
    request.options = options;
    await step(request,'save');
    let temp, committed, times = 0;
    const name = request.name || options.suggestedName;
    return {
      name,
      async getFile() {
        const stage = ['first','ready','last','verify'][times++];
        await step(request,stage);
        const content = request.occupied===stage ? 'existing' : committed ?? '';
        const file = new File([content],name,{lastModified:request.changed===stage ? 2 : 1});
        if (stage === 'verify' && request.corrupt) {
          file.arrayBuffer = async () => new ArrayBuffer(file.size);
        }
        return file;
      },
      async createWritable() {
        await step(request,'create');
        return {
          async write(bytes) {
            await step(request,'write');
            temp = new Uint8Array(bytes);
          },
          async close() {
            await step(request,'close');
            committed = temp;
            request.output = new TextDecoder().decode(committed);
          },
          async abort() {await step(request,'abort');},
        };
      },
    };
  };
}

export function scenarios(page) {
  return {
    plan:options => page.evaluate(o=>picker.plan(o),options),
    result:id => page.evaluate(i=>{
      const {steps,output,options} = picker.requests[i];
      return {steps,output,options};
    },id),
    wait:(id,stage) => page.waitForFunction(([i,s])=>picker.requests[i]?.steps.includes(s),[id,stage]),
    release:id => page.evaluate(async i=>{
      picker.requests[i].release();
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
    },id),
  };
}
