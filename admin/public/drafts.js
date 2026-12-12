'use strict';
// One record per cat; scopes are opaque server-issued hashes of actor and environment.
(function(root) {
  const fields=['name','sex','coatColor','ageEstimate','breed','bodySize','neuterStatus','personalityTags','intro','frequentLocationName','status','aliases','birthMonth','interactionGuide','adoptionStatus'];
  const raw=(cat,key)=>Array.isArray(cat[key])?cat[key].join('、'):String(cat[key]??'');
  function valid(draft,id) {
    return draft?.schema===1 && draft.id===id && draft.base?.id===id && Number.isSafeInteger(draft.base.profileVersion) &&
      draft.base.profileVersion>=0 && typeof draft.revision==='string' && Number.isFinite(Date.parse(draft.savedAt)) &&
      fields.concat('reason').every(key=>typeof draft.values?.[key]==='string') &&
      (!draft.pending || (draft.pending.payload?.id===id && typeof draft.pending.fingerprint==='string' && typeof draft.pending.payload.requestKey==='string'));
  }
  function create(storage,scope) {
    if(!/^[a-f0-9]{64}$/.test(scope))throw Error('草稿身份尚未核验');
    const prefix='yzym-admin-draft:v1:'+scope+':';
    const key=id=>prefix+encodeURIComponent(id);
    function get(id) {
      const value=storage.getItem(key(id));if(!value)return null;
      const draft=JSON.parse(value);if(!valid(draft,id))throw Error('本机草稿格式不完整');return draft;
    }
    return {
      get,
      list() {
        const result=[];
        for(let i=0;i<storage.length;i++) {
          const name=storage.key(i);if(!name?.startsWith(prefix))continue;
          const id=decodeURIComponent(name.slice(prefix.length)),draft=get(id);if(draft)result.push(draft);
        }
        return result.sort((a,b)=>b.savedAt.localeCompare(a.savedAt));
      },
      save(id,base,values,pending=null) {
        const revision=globalThis.crypto.randomUUID();
        const draft={schema:1,id,base,values,pending,savedAt:new Date().toISOString(),revision};
        if(!valid(draft,id))throw Error('草稿资料不完整');
        const serialized=JSON.stringify(draft);if(serialized.length>100000)throw Error('草稿内容过大');
        storage.setItem(key(id),serialized);return draft;
      },
      remove(id,revision) {
        if(revision && get(id)?.revision!==revision)return false;
        storage.removeItem(key(id));return true;
      }
    };
  }
  function restorePlan(draft,latest) {
    const changes=fields.filter(key=>draft.values[key]!==raw(draft.base,key)).map(field=>({field,before:raw(draft.base,field),after:draft.values[field],latest:raw(latest,field)}));
    // An uncertain save must keep its original version and request key for receipt lookup.
    const retry=!!draft.pending;
    const values=Object.fromEntries(fields.map(key=>[key,retry?draft.values[key]:raw(latest,key)]));
    if(!retry)for(const change of changes)values[change.field]=change.after;
    values.reason=draft.values.reason;
    return {changes,values,base:retry?draft.base:latest,pending:draft.pending,conflict:latest.profileVersion!==draft.base.profileVersion,retry};
  }
  const api={create,restorePlan};root.AdminDrafts=api;
  if(typeof module==='object'&&module.exports)module.exports=api;
})(typeof window==='object'?window:globalThis);
