export const $ = id => document.getElementById(id);
export const set = (id, text) => { $(id).textContent = text; };
export function element(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}
export const usd = n => n == null ? '—' : 'US$' + n.toFixed(2);
export const minutes = seconds => seconds == null ? '—' : (seconds/60).toFixed(1) + ' min';

export function fields(container, description) {
  const inputs = {};
  for (const [name,title,min,max,step='any'] of description) {
    const label = element('label', title);
    const input = document.createElement('input');
    Object.assign(input, {type:'number', min, max, step, required:true, name});
    label.append(input);
    $(container).append(label);
    inputs[name] = input;
  }
  return inputs;
}
export const numbers = inputs => Object.fromEntries(Object.entries(inputs).map(([k,v]) => [k,v.valueAsNumber]));

export function download(name, contents) {
  const csv = typeof contents === 'string';
  const link = element('a','');
  const url = URL.createObjectURL(new Blob([csv ? contents : JSON.stringify(contents,null,2)],
    {type:csv?'text/csv':'application/json'}));
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
