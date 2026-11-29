const BASE = 'http://127.0.0.1:8000';
export async function api(path, options={}) {
  const response = await fetch(BASE + path, {headers:{'Content-Type':'application/json'}, ...options});
  const data = await response.json();
  if (!response.ok) throw new Error(data.detail || 'Request failed');
  return data;
}
