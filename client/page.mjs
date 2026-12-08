import { createApi, createGate, ClientError, publicResult, resultValue, componentState, componentReady, lines, imageSource, loginLink, screenshotPoint, parseObject, containsSecret, formPatch, draftFrom, personaCatalog, updatePersonaCard } from './core.mjs';
import { FIELD_GROUPS, BRIDGE_CREDENTIAL_FIELDS, ACTIONS } from './schema.mjs';

export function createPlugin(React, dictionaries, routes, style) {
  const h = React.createElement;
  const { useState, useEffect, useRef, useMemo, useId } = React;
  const NS = 'one-fish';
  const tabs = ['overview','memory','weixin','qq','douyin','tieba','bridge','advanced'];
  function Button({ app, target, label, onClick, disabled = false, primary = false, type = 'button' }) {
    return h('button', { type, className: primary ? 'of-button of-primary' : 'of-button', disabled: app.busy || disabled || target && !app.ready(target), title: target && !app.ready(target) ? app.t('service.missing') : undefined, onClick }, app.t(label));
  }
  function Field({ t, spec, value, set, disabled }) {
    const id = useId();
    const props = { id, name: spec.name, disabled, value: value ?? '', onChange: event => set(event.target.value), 'aria-describedby': spec.type === 'list' ? `${id}-hint` : undefined };
    let input;
    if (spec.type === 'boolean' || spec.type === 'select') {
      const options = spec.type === 'boolean' ? ['true','false'] : spec.options;
      input = h('select', props, h('option', { value: '' }, t('keep')), ...options.map(option => h('option', { key: option, value: option }, t(`option.${option}`))));
    } else if (['list','multiline'].includes(spec.type)) input = h('textarea', { ...props, rows: spec.type === 'list' ? 3 : 5 });
    else input = h('input', { ...props, type: spec.secret ? 'password' : spec.type === 'number' ? 'number' : 'text', min: spec.min, max: spec.max, step: spec.type === 'number' ? 1 : undefined, autoComplete: spec.secret ? 'new-password' : 'off', spellCheck: false });
    return h('div', { className: `of-field ${['list','multiline'].includes(spec.type) ? 'of-wide' : ''}` }, h('label', { htmlFor: id }, t(`field.${spec.name}`)), input, spec.type === 'list' && h('small', { id: `${id}-hint` }, t('list.hint')));
  }
  function Fields({ app, fields, draft, setDraft, disabled }) {
    return h('div', { className: 'of-fields' }, ...fields.map(spec => h(Field, { key: spec.name, t: app.t, spec, value: draft[spec.name], set: value => setDraft(previous => ({ ...previous, [spec.name]: value })), disabled: app.busy || disabled })));
  }
  function Card({ app, title, description, children }) {
    return h('section', { className: 'of-card' }, h('div', { className: 'of-card-head' }, h('h3', null, app.t(title)), description && h('p', null, app.t(description))), children);
  }
  function Actions({ children }) { return h('div', { className: 'of-actions' }, children); }
  function ConfigForm({ app, target, group, action, loadAction, loadPath, wrap = value => value, description }) {
    const fields = FIELD_GROUPS[group];
    const [draft, setDraft] = useState({});
    const [loaded, setLoaded] = useState(false);
    const clearSecrets = () => setDraft(previous => Object.fromEntries(Object.entries(previous).filter(([key]) => !fields.find(field => field.name === key)?.secret)));
    async function load() {
      await app.run(target, loadAction, {}, { read: true, onSuccess: value => {
        let config = value.config ?? value.cfg ?? resultValue(value);
        if (loadPath) config = config?.[loadPath] || {};
        setDraft(draftFrom(fields.filter(field => !field.secret), config)); setLoaded(true);
      } });
    }
    async function submit(event) {
      event.preventDefault();
      try {
        const patch = formPatch(fields, draft);
        clearSecrets();
        if (!Object.keys(patch).length) throw new ClientError('NO_CHANGES');
        await app.run(target, action, wrap(patch), { sensitive: fields.some(field => field.secret && patch[field.name]), onSuccess: () => { setDraft({}); setLoaded(false); } });
      } catch (error) { app.fail(error); }
    }
    return h('form', { onSubmit: submit }, description && h('p', { className: 'of-note' }, app.t(description)), h(Fields, { app, fields, draft, setDraft, disabled: !app.ready(target) }), h(Actions, null, loadAction && h(Button, { app, target, label: loaded ? 'config.reload' : 'config.load', onClick: load }), h(Button, { app, target, label: 'save', primary: true, type: 'submit' })));
  }
  function Badge({ app, ready, state }) {
    const key = `state.${state}`;
    const known = Object.hasOwn(dictionaries.en, key);
    return h('span', { className: `of-badge ${ready ? 'of-good' : 'of-muted'}` }, app.t(ready ? 'service.ready' : 'service.missing'), ready && state ? ` · ${known ? app.t(key) : state}` : '');
  }
  function Overview({ app, navigate }) {
    return h(React.Fragment, null,
      h('p', { className: 'of-note' }, app.t('overview.note')),
      h('div', { className: 'of-overview' }, ...['memory','social','native','tieba','bridge'].map(target => {
        const state = app.state(target);
        return h('section', { className: 'of-card', key: target }, h('h3', null, app.t(`target.${target}`)), h(Badge, { app, ready: app.ready(target), state: state.state }),
          h('p', null, app.t(`overview.${target}`)),
          state.error && h('p', { className: 'of-error' }, JSON.stringify(publicResult(state.error))),
          h('button', { className:'of-button', disabled:app.busy, onClick: () => navigate(target === 'native' ? 'weixin' : target === 'social' ? 'qq' : target) }, app.t('manage')));
      })),
      h(Card, { app, title:'social.controls',description:'social.controls.note' }, h(Actions, null,
        h(Button, { app, target:'social',label: app.state('social').networkEnabled ? 'social.goOffline' : 'social.goOnline', onClick: () => app.run('social','online.set',{enabled: !app.state('social').networkEnabled}) }),
        h(Button, { app, target:'social',label: app.state('social').backgroundEnabled ? 'social.stopBackground' : 'social.startBackground', disabled: !app.state('social').networkEnabled && !app.state('social').backgroundEnabled, onClick: () => app.run('social','background.set',{enabled: !app.state('social').backgroundEnabled}) }))),
      h('details', null, h('summary', null, app.t('status.details')), h('pre', null, JSON.stringify(publicResult(app.status), null, 2))));
  }
  function Memory({ app }) {
    const memory = app.state('memory');
    const personality = memory.personality;
    return h(React.Fragment, null,
      h(Card,{app,title:'memory.shared',description:'memory.shared.note'},
        h('dl',{className:'of-metrics'},...['active','archived'].map(key=>h('div',{key},h('dt',null,app.t(`memory.count.${key}`)),h('dd',null,memory.memoryCounts?.[key] ?? 0))),h('div',null,h('dt',null,app.t('memory.pending')),h('dd',null,memory.pendingObservations ?? 0))),
        personality && h(React.Fragment,null,h('p',{className:'of-personality-name'},app.t('memory.personalityVersion',{name:personality.name,revision:personality.revision})),h('div',{className:'of-traits'},...Object.entries(personality.traits || {}).filter(([,value])=>Number.isFinite(value)).map(([key,value])=>h('label',{key},h('span',null,app.t(`trait.${key}`),h('strong',null,`${Number(value).toFixed(2)} / 10`)),h('progress',{max:10,value,'aria-label':app.t(`trait.${key}`)}))))),
        memory.learningState && h('p',{className:'of-note'},app.t(`learning.${memory.learningState.status}`)),
        memory.learningState?.lastError && h('p',{className:'of-error'},app.t('memory.lastError',{code:memory.learningState.lastError}))),
      h(Card, { app,title:'memory.config',description:'memory.note' }, h(ConfigForm, { app,target:'memory',group:'memory',action:'config.patch',loadAction:'config.get',wrap: patch => ({patch}) })),
      h(Card, { app,title:'memory.operations' }, h(Actions, null,
        h(Button,{app,target:'memory',label:'memory.sync',onClick: () => app.run('memory','sync')}),
        h(Button,{app,target:'memory',label:'memory.maintain',onClick: () => app.run('memory','maintain')}),
        h(Button,{app,target:'memory',label:'memory.learn',disabled: app.state('memory').learningEnabled !== true,onClick: () => app.run('memory','learning.run')}))),
      h(Persona, { app }));
  }
  function Persona({ app }) {
    const [draft,setDraft] = useState({});
    const [card,setCard] = useState(null);
    const [templates,setTemplates] = useState([]);
    const [template,setTemplate] = useState('');
    const [loaded,setLoaded] = useState(false);
    async function load() {
      await app.run('social','request',{method:'GET',path:'/persona/state'}, {read:true,onSuccess: response => {
        const view = personaCatalog(response);
        setTemplates(view.templates);setTemplate('');setLoaded(true);setCard(view.card);
        setDraft(view.card ? draftFrom(FIELD_GROUPS.persona,{...(view.card.data ?? view.card),fresh:false}) : {});
      }});
    }
    function chooseTemplate(id) {
      const value = templates.find(item=>item.id===id);
      setTemplate(id);
      if(value){setCard(value.card);setDraft(draftFrom(FIELD_GROUPS.persona,{...(value.card.data ?? value.card),fresh:false}));}
    }
    async function save(event) {
      event.preventDefault();
      try {
        const {fresh,...patch} = formPatch(FIELD_GROUPS.persona,draft);
        const next = updatePersonaCard(card,patch);
        await app.run('social','request',{method:'POST',path:'/persona/apply',body:{card:next,fresh:fresh===true}});
      } catch(error) { app.fail(error); }
    }
    return h(Card,{app,title:'persona.title',description:'persona.note'},h('form',{onSubmit:save},
      loaded && !card && h('p',{className:'of-note'},app.t('persona.empty')),
      templates.length>0 && h('label',{className:'of-field'},app.t('persona.template'),h('select',{value:template,disabled:app.busy,onChange:event=>chooseTemplate(event.target.value)},h('option',{value:''},app.t('persona.choose')),...templates.map(item=>h('option',{key:item.id,value:item.id},item.title || item.id)))),
      h(Fields,{app,fields:FIELD_GROUPS.persona,draft,setDraft,disabled:!app.ready('social') || !card}),h(Actions,null,h(Button,{app,target:'social',label:'config.load',onClick:load}),h(Button,{app,target:'social',label:'persona.save',type:'submit',primary:true,disabled:!card}))));
  }
  function Weixin({ app }) {
    const [login,setLogin] = useState(null);
    const [code,setCode] = useState('');
    const native = app.state('native').channels?.weixin || {};
    async function update(action,args) {
      setLogin(previous => previous ? {...previous,qrUrl:null,qr:null} : previous);
      await app.run('native',action,args,{sensitive:true,read:action.endsWith('.poll'),onSuccess: value => {if(action==='weixin.login.cancel'){setLogin(null);setCode('');}else setLogin(previous => ({...previous,...value}));}});
    }
    useEffect(() => { if (login && !['starting','qr','verification-required','verifying'].includes(login.state)) setCode(''); },[login?.state]);
    const url = loginLink(login?.qrUrl);
    return h(React.Fragment,null,
      h(Card,{app,title:'weixin.login',description:'weixin.note'},h(Badge,{app,ready:app.ready('native'),state:login?.state || native.state}),h(Actions,null,
        h(Button,{app,target:'native',label:'login.start',disabled:native.credentialStoreAvailable===false || native.credentialWritable===false,onClick:()=>update('weixin.login.start',{})}),
        h(Button,{app,target:'native',label:'login.poll',disabled:!login?.attempt,onClick:()=>update('weixin.login.poll',{attempt:login.attempt})}),
        h(Button,{app,target:'native',label:'login.cancel',onClick:()=>update('weixin.login.cancel',{})})),
        imageSource(login?.qr) && h('img',{src:imageSource(login.qr),className:'of-qr',alt:app.t('login.qrAlt')}),
        url && h('a',{href:url,target:'_blank',rel:'noopener noreferrer',className:'of-link'},app.t('login.open')),
        login?.state === 'starting' && h('p',{className:'of-note'},app.t('login.pollHint')),
        login?.needsVerification && h('form',{onSubmit:event=>{event.preventDefault();const value=code;setCode('');void update('weixin.login.verify',{attempt:login.attempt,value});}},h(Field,{t:app.t,spec:{name:'verification',secret:true},value:code,set:setCode,disabled:app.busy}),h(Button,{app,target:'native',label:'login.verify',type:'submit',disabled:!/^\d{1,12}$/.test(code)})),
        h(Actions,null,h(Button,{app,target:'native',label:'connect',disabled:native.configured===false,onClick:()=>app.run('native','weixin.connect')}),h(Button,{app,target:'native',label:'disconnect',onClick:()=>app.run('native','weixin.disconnect')}))),
      h(Card,{app,title:'weixin.config',description:'native.config.note'},h(ConfigForm,{app,target:'native',group:'weixin',action:'weixin.configure'})));
  }
  function QQ({ app }) {
    const [secret,setSecret] = useState('');
    const native = app.state('native').channels?.qqbot || {};
    return h(React.Fragment,null,
      h(Card,{app,title:'qq.personal',description:'qq.personal.note'},h(ConfigForm,{app,target:'social',group:'onebot',action:'qq.config',loadAction:'config.get',loadPath:'qq'}),h(Actions,null,
        h(Button,{app,target:'social',label:'connect',disabled:!app.state('social').networkEnabled,onClick:()=>app.run('social','qq.config',{enabled:true})}),
        h(Button,{app,target:'social',label:'disconnect',disabled:!app.state('social').networkEnabled,onClick:()=>app.run('social','qq.config',{enabled:false})}))),
      h(Card,{app,title:'qq.official',description:'qq.official.note'},h(Badge,{app,ready:app.ready('native'),state:native.state}),h(ConfigForm,{app,target:'native',group:'qqbot',action:'qqbot.configure'}),
        h('form',{onSubmit:event=>{event.preventDefault();const value=secret;setSecret('');void app.run('native','qqbot.secret.set',{value},{sensitive:true});}},h(Field,{t:app.t,spec:{name:'appSecret',secret:true},value:secret,set:setSecret,disabled:app.busy || !app.ready('native')}),h(Button,{app,target:'native',label:'secret.save',type:'submit',disabled:!secret.trim() || native.credentialWritable===false})),
        h(Actions,null,h(Button,{app,target:'native',label:'connect',disabled:native.configured===false || native.appIdConfigured===false,onClick:()=>app.run('native','qqbot.connect')}),h(Button,{app,target:'native',label:'disconnect',onClick:()=>app.run('native','qqbot.disconnect')}))));
  }
  function Douyin({ app }) {
    const [shot,setShot] = useState(null);
    const [point,setPoint] = useState({x:'',y:''});
    const [allowClick,setAllowClick] = useState(false);
    async function capture() { await app.run('social','douyin.screenshot',{checkLogin:true},{read:true,sensitive:true,onSuccess: response => {
      const value = resultValue(response); const image = imageSource(value.image);
      if (!image || !Number.isInteger(value.width) || !Number.isInteger(value.height) || value.width<1 || value.height<1) throw new ClientError('INVALID_IMAGE');
      setShot({image,width:value.width,height:value.height,loggedIn:value.loggedIn});
    }}); }
    async function click(value) { if (!allowClick) return; await app.run('social','douyin.click',value,{onSuccess:()=>setShot(null)}); }
    const active = app.state('social').networkEnabled === true;
    return h(React.Fragment,null,
      h(Card,{app,title:'douyin.config',description:'douyin.note'},h(ConfigForm,{app,target:'social',group:'douyin',action:'douyin.config',loadAction:'config.get',loadPath:'douyin'}),h(Actions,null,
        h(Button,{app,target:'social',label:'douyin.enable',disabled:!active,onClick:()=>app.run('social','douyin.config',{enabled:true})}),
        h(Button,{app,target:'social',label:'douyin.disable',disabled:!active,onClick:()=>app.run('social','douyin.config',{enabled:false})}))),
      h(Card,{app,title:'douyin.login',description:'douyin.login.note'},h(Actions,null,
        h(Button,{app,target:'social',label:'browser.start',disabled:!active,onClick:()=>app.run('social','douyin.browser.start')}),
        h(Button,{app,target:'social',label:'browser.close',disabled:!active,onClick:async()=>{setShot(null);await app.run('social','douyin.browser.close');}}),
        h(Button,{app,target:'social',label:'screenshot',disabled:!active,onClick:capture})),
        shot && h('div',{className:'of-shot'},h('p',null,app.t(shot.loggedIn ? 'login.connected' : 'douyin.scan')),h('img',{src:shot.image,alt:app.t('screenshot.alt'),onClick:event=>{if(allowClick && !app.busy && app.ready('social')) void click(screenshotPoint(event,shot.width,shot.height));},className:allowClick?'of-clickable':undefined}),h('p',{className:'of-note'},app.t('screenshot.size',{width:shot.width,height:shot.height}))),
        h('label',{className:'of-check'},h('input',{type:'checkbox',checked:allowClick,disabled:app.busy,onChange:event=>setAllowClick(event.target.checked)}),app.t('douyin.clickEnable')),
        h('form',{onSubmit:event=>{event.preventDefault();void click({x:Number(point.x),y:Number(point.y)});}},h('div',{className:'of-fields'},...['x','y'].map(name=>h(Field,{key:name,t:app.t,spec:{name,type:'number',min:0,max:shot ? shot[name==='x'?'width':'height']-1:undefined},value:point[name],set:value=>setPoint(previous=>({...previous,[name]:value})),disabled:app.busy}))),h(Button,{app,target:'social',label:'douyin.click',type:'submit',disabled:!active || !allowClick || !shot || point.x==='' || point.y===''}))));
  }
  function Tieba({ app }) {
    const [cookie,setCookie] = useState('');
    const [confirm,setConfirm] = useState(false);
    return h(React.Fragment,null,
      h(Card,{app,title:'tieba.account',description:'secret.note'},h('form',{onSubmit:event=>{event.preventDefault();const value=cookie;setCookie('');void app.run('tieba','cookie.set',{cookie:value},{sensitive:true});}},h(Field,{t:app.t,spec:{name:'cookie',secret:true},value:cookie,set:setCookie,disabled:app.busy || !app.ready('tieba')}),h(Actions,null,h(Button,{app,target:'tieba',label:'secret.save',type:'submit',disabled:!cookie.trim()}),h(Button,{app,target:'tieba',label:'secret.clear',onClick:()=>{setCookie('');void app.run('tieba','cookie.clear',{}, {sensitive:true});}})))),
      h(Card,{app,title:'tieba.config',description:'tieba.note'},h(ConfigForm,{app,target:'tieba',group:'tieba',action:'config.save',loadAction:'config.get',wrap:patch=>({patch})})),
      h(Card,{app,title:'tieba.operations'},h('label',{className:'of-check'},h('input',{type:'checkbox',checked:confirm,disabled:app.busy,onChange:event=>setConfirm(event.target.checked)}),app.t('tieba.confirm')),h(Actions,null,
        h(Button,{app,target:'tieba',label:'tieba.collect',onClick:()=>app.run('tieba','collect')}),
        h(Button,{app,target:'tieba',label:'tieba.run',disabled:!confirm || app.state('tieba').running===true,onClick:()=>{setConfirm(false);void app.run('tieba','run',{confirm:true});}}),
        h('button',{type:'button',className:'of-button',disabled:app.stopping || !app.ready('tieba'),onClick:app.stopTieba},app.t('stop')))));
  }
  function Bridge({ app }) {
    const slots = app.state('bridge').slots || [];
    const [selected,setSelected] = useState('');
    const [platform,setPlatform] = useState('onebot');
    const [draft,setDraft] = useState({'replyEnabled':'false'});
    const [credentials,setCredentials] = useState({});
    const [login,setLogin] = useState(null);
    const slot = slots.find(item=>item.id===selected);
    const kind = slot?.platform || platform;
    const fields = [...FIELD_GROUPS.bridge,...(kind==='onebot'?[{name:'wsUrl',type:'text'}]:[]),...(kind==='feishu'?[{name:'domain',type:'select',options:['feishu','lark']}]:[])];
    function choose(id) { setSelected(id);setDraft(id?{}:{replyEnabled:'false'});setCredentials({});setLogin(null); }
    async function save(event) {
      event.preventDefault();
      try {
        const config = formPatch(fields,draft);
        const secretFields = BRIDGE_CREDENTIAL_FIELDS[kind];
        const values = Object.fromEntries(Object.entries(formPatch(secretFields,credentials)).filter(([,value])=>value!==''));
        setCredentials({});
        const allowCount = config.allowFrom === undefined ? slot?.allowFromCount || 0 : config.allowFrom.length;
        const replies = config.replyEnabled === undefined ? slot?.replyEnabled === true : config.replyEnabled;
        if ((!selected || replies) && !allowCount) throw new ClientError('ALLOW_FROM_REQUIRED');
        await app.run('bridge',selected?'config':'add',{...(selected?{id:selected}:{platform:kind}),config,credentials:values},{sensitive:true,onSuccess: response=>{setSelected(response.value?.id || selected);setDraft({});setLogin(null);}});
      } catch(error) { app.fail(error); }
    }
    async function loginAction(action) { setLogin(null);await app.run('bridge',action,{id:selected},{read:action==='login.poll',sensitive:true,onSuccess: response=>setLogin(response.value)}); }
    const qr = imageSource(login?.qr);
    return h(React.Fragment,null,
      h(Card,{app,title:'bridge.list',description:'bridge.note'},
        h('div',{className:'of-bridge-list'},...slots.map(item=>h('button',{key:item.id,disabled:app.busy,className:`of-slot ${selected===item.id?'of-selected':''}`,onClick:()=>choose(item.id)},h('strong',null,app.t(`platform.${item.platform}`)),h(Badge,{app,ready:app.ready('bridge'),state:item.state}),h('small',null,app.t(item.replyEnabled?'bridge.repliesOn':'bridge.repliesOff')),h('small',null,app.t('bridge.entry',{id:item.id.slice(-8)})),h('small',null,app.t('bridge.allowCount',{count:item.allowFromCount}))))),
        h(Actions,null,h(Button,{app,target:'bridge',label:'bridge.new',onClick:()=>choose('')}),h(Button,{app,target:'bridge',label:'refresh',onClick:()=>app.refresh()}))),
      h(Card,{app,title:selected?'bridge.edit':'bridge.add',description:'bridge.config.note'},h('form',{onSubmit:save},!selected && h('label',{className:'of-field'},app.t('field.platform'),h('select',{value:platform,disabled:app.busy,onChange:event=>{setPlatform(event.target.value);setCredentials({});setDraft({replyEnabled:'false'});}},...['onebot','telegram','feishu','wechat','qq'].map(id=>h('option',{key:id,value:id},app.t(`platform.${id}`))))),h(Fields,{app,fields,draft,setDraft,disabled:!app.ready('bridge')}),h('p',{className:'of-note'},app.t('secret.note')),h(Fields,{app,fields:BRIDGE_CREDENTIAL_FIELDS[kind],draft:credentials,setDraft:setCredentials,disabled:!app.ready('bridge')}),h(Actions,null,h(Button,{app,target:'bridge',label:'save',type:'submit',primary:true,disabled:slot?.connected===true}))),
        selected && h(Actions,null,
          h(Button,{app,target:'bridge',label:'login.start',disabled:!slot?.capabilities?.qrLogin,onClick:()=>loginAction('login.start')}),
          h(Button,{app,target:'bridge',label:'login.poll',disabled:!slot?.capabilities?.qrLogin,onClick:()=>loginAction('login.poll')}),
          h(Button,{app,target:'bridge',label:'connect',disabled:!slot?.configured || !slot?.allowFromCount,onClick:()=>app.run('bridge','start',{id:selected})}),
          h(Button,{app,target:'bridge',label:'stop',onClick:async()=>{setLogin(null);await app.run('bridge','stop',{id:selected});}})),
        slot && !slot.allowFromCount && h('p',{className:'of-note'},app.t('bridge.allowRequired')),
        kind==='qq' && h('p',{className:'of-note'},app.t('bridge.qqScan')),
        login && h('p',{className:'of-note'},app.t(`state.${login.phase}`)),qr && h('img',{className:'of-qr',src:qr,alt:app.t('login.qrAlt')})));
  }
  function Advanced({ app }) {
    const [target,setTarget] = useState('social');
    const [action,setAction] = useState('request');
    const [args,setArgs] = useState('{}');
    const [filter,setFilter] = useState('');
    const [route,setRoute] = useState('GET /channels/state');
    const [method,setMethod] = useState('GET');
    const [path,setPath] = useState('/channels/state');
    const [tiebaActions,setTiebaActions] = useState([]);
    function secretAction(target, action, path) {
      return /secret|cookie|credential|token|login\.verify/i.test(action) || target==='social' && action==='request' && /cookie|credential|token|login\/complete/i.test(path);
    }
    const credentialAction = secretAction(target,action,path);
    const [passwordMode,setPasswordMode] = useState(false);
    const protectedInput = credentialAction || passwordMode;
    async function submit(event) {
      event.preventDefault();
      const submitted = args;
      if (protectedInput) setArgs('{}');
      try {
        const parsed = parseObject(submitted);
        if (containsSecret(parsed) && !protectedInput) { setPasswordMode(true);setArgs('{}');throw new ClientError('USE_SECRET_FORM'); }
        if (target==='tieba' && action==='run' && parsed.confirm!==true) throw new ClientError('CONFIRM_REQUIRED');
        const payload = target==='social' && action==='request' ? {method,path,...(method==='GET'?{}:{body:parsed})} : parsed;
        await app.run(target,action,payload,{read:target==='social'&&action==='request'&&method==='GET',sensitive:protectedInput});
      } catch(error) { app.fail(error); }
    }
    const visible = routes.filter(item=>`${item.method} ${item.path}`.toLowerCase().includes(filter.toLowerCase()));
    return h(Card,{app,title:'advanced.title',description:'advanced.note'},h('form',{onSubmit:submit},
      h('div',{className:'of-fields'},
        h('label',{className:'of-field'},app.t('advanced.target'),h('select',{value:target,disabled:app.busy,onChange:event=>{const value=event.target.value;setTarget(value);setAction(ACTIONS[value][0]);setArgs('{}');}},...Object.keys(ACTIONS).map(id=>h('option',{key:id,value:id},app.t(`target.${id}`))))),
        h('label',{className:'of-field'},app.t('advanced.action'),h('input',{value:action,list:'of-action-list',disabled:app.busy,onChange:event=>{setAction(event.target.value);setArgs('{}');}}),h('datalist',{id:'of-action-list'},...[...new Set([...ACTIONS[target],...(target==='tieba'?tiebaActions:[])])].map(id=>h('option',{key:id,value:id}))))),
      target==='social' && action==='request' && h(React.Fragment,null,
        h('label',{className:'of-field'},app.t('advanced.search',{count:routes.length}),h('input',{type:'search',value:filter,onChange:event=>setFilter(event.target.value)})),
        h('label',{className:'of-field'},app.t('advanced.route'),h('select',{value:route,disabled:app.busy,onChange:event=>{setRoute(event.target.value);const [verb,...parts]=event.target.value.split(' ');setMethod(verb);setPath(parts.join(' '));setArgs('{}');}},h('option',{value:''},app.t('advanced.custom')),...visible.map(item=>h('option',{key:`${item.method} ${item.path}`,value:`${item.method} ${item.path}`},`${item.method} ${item.path}`)))),
        h('div',{className:'of-fields'},h('label',{className:'of-field'},app.t('advanced.method'),h('select',{value:method,disabled:app.busy,onChange:event=>setMethod(event.target.value)},...['GET','POST','PUT','DELETE'].map(value=>h('option',{key:value,value},value)))),h('label',{className:'of-field'},app.t('advanced.path'),h('input',{value:path,disabled:app.busy,onChange:event=>{setPath(event.target.value);setArgs('{}');}})))),
      h('label',{className:'of-check'},h('input',{type:'checkbox',checked:protectedInput,disabled:app.busy || credentialAction,onChange:event=>{setPasswordMode(event.target.checked);setArgs('{}');}}),app.t('advanced.private')),
      h('label',{className:'of-field'},app.t('advanced.args'),protectedInput ? h('input',{type:'password',value:args,disabled:app.busy,autoComplete:'new-password',onChange:event=>setArgs(event.target.value)}) : h('textarea',{rows:9,value:args,disabled:app.busy,spellCheck:false,onChange:event=>setArgs(event.target.value)})),
      h(Actions,null,h(Button,{app,target,label:'execute',type:'submit',primary:true,disabled:!action.trim()}),target==='tieba' && h(Button,{app,target:'tieba',label:'advanced.loadActions',onClick:()=>app.run('tieba','actions',{}, {read:true,onSuccess:response=>setTiebaActions(response.actions?.map(item=>item.action)||[])})}))));
  }
  function Page({ ctx }) {
    const t = ctx.locale.bind(NS);
    const [tab,setTab] = useState('overview');
    const [status,setStatus] = useState(null);
    const [busy,setBusy] = useState(false);
    const [stopping,setStopping] = useState(false);
    const [pendingAction,setPendingAction] = useState(null);
    const [notice,setNotice] = useState(null);
    const [output,setOutput] = useState(null);
    const alive = useRef(false);
    const apiRef = useRef(null);
    const pendingRef = useRef(null);
    const gate = useMemo(()=>createGate(),[]);
    const stopGate = useMemo(()=>createGate(),[]);
    React.useSyncExternalStore(listener=>ctx.locale.subscribe(listener),()=>ctx.locale.getSnapshot(),()=>ctx.locale.getSnapshot());
    function fail(error) { if(alive.current) setNotice({kind:'error',code:error.code || 'NETWORK_ERROR',message:publicResult({message:error.message}).message || ''}); }
    async function refresh() {
      const api = apiRef.current;
      if (gate.pending || !api) return;
      setBusy(true);
      try { await gate.run(async()=>{const value=await api.status();if(alive.current && apiRef.current===api){setStatus(value);setNotice(null);}}); } catch(error) { if(error.name!=='AbortError') fail(error); } finally { if(alive.current)setBusy(false); }
    }
    async function run(target,action,args={},options={}) {
      const api = apiRef.current;
      if (gate.pending || !api || !componentReady(status,target)) return;
      const request = {target,action,api,stopRequested:false};
      pendingRef.current=request;
      setBusy(true);setPendingAction({target,action});setNotice(null);setOutput(null);
      try { return await gate.run(async()=>{
        const value = await api.action(target,action,args,options.read===true);
        if(!alive.current || apiRef.current!==api) return;
        options.onSuccess?.(value);
        if(!request.stopRequested) {
          setNotice({kind:'success',key:value.restartRequired ? 'success.restart' : 'success'});
          if (!options.sensitive) setOutput(publicResult(value));
        }
        try { const next=await api.status();if(alive.current && apiRef.current===api)setStatus(next); } catch(error) { if(error.name!=='AbortError' && alive.current && apiRef.current===api && !request.stopRequested)setNotice({kind:'error',code:'REFRESH_FAILED',message:publicResult({message:error.message}).message}); }
        return value;
      }); } catch(error) {
        const expectedStop=request.stopRequested && target==='tieba' && action==='run' && error.code==='ROUND_ABORTED';
        if(error.name!=='AbortError' && apiRef.current===api && !expectedStop) fail(error);
      } finally {
        if(pendingRef.current===request) pendingRef.current=null;
        if(alive.current && apiRef.current===api){setBusy(false);setPendingAction(null);}
      }
    }
    async function stopTieba() {
      const api = apiRef.current;
      if (!api || stopGate.pending || !componentReady(status,'tieba')) return;
      const round=pendingRef.current;
      if(round?.api===api && round.target==='tieba' && round.action==='run') round.stopRequested=true;
      setStopping(true);
      try { await stopGate.run(async()=>{
        const value = await api.action('tieba','stop');
        if (!alive.current || apiRef.current!==api) return;
        setNotice({kind:'success',key:'success'});setOutput(publicResult(value));
        try { const next = await api.status();if (alive.current && apiRef.current===api)setStatus(next); }
        catch(error) { if(error.name!=='AbortError' && alive.current && apiRef.current===api)setNotice({kind:'error',code:'REFRESH_FAILED',message:publicResult({message:error.message}).message}); }
      }); } catch(error) { if(error.name!=='AbortError' && apiRef.current===api) fail(error); } finally { if(alive.current && apiRef.current===api)setStopping(false); }
    }
    useEffect(()=>{
      const api = createApi((input,init)=>(window.__DSH_TRANSPORT__?.fetch ?? globalThis.fetch)(input,init));
      apiRef.current=api;alive.current=true;
      void Promise.resolve().then(()=>{if(apiRef.current===api)return refresh();});
      return()=>{alive.current=false;api.dispose();if(apiRef.current===api)apiRef.current=null;};
    },[]);
    const app = {t,status,busy,stopping,stopTieba,ready:target=>componentReady(status,target),state:target=>componentState(status,target),run,refresh,fail};
    const panels = {overview:()=>h(Overview,{app,navigate:setTab}),memory:()=>h(Memory,{app}),weixin:()=>h(Weixin,{app}),qq:()=>h(QQ,{app}),douyin:()=>h(Douyin,{app}),tieba:()=>h(Tieba,{app}),bridge:()=>h(Bridge,{app}),advanced:()=>h(Advanced,{app})};
    return h('div',{className:'of-root','aria-busy':busy},h('style',null,style),
      h('header',{className:'of-header'},h('div',null,h('div',{className:'of-eyebrow'},t('brand')),h('h2',null,t('title')),h('p',null,t('description'))),h('div',{className:'of-header-actions'},h('span',{className:'of-badge'},t('version',{version:status?.version || '2.0.0'})),h(Button,{app,label:'refresh',onClick:refresh}),pendingAction?.target==='tieba' && pendingAction.action==='run' && h('button',{type:'button',className:'of-button',disabled:stopping,onClick:stopTieba},t('stop')))),
      h('nav',{className:'of-tabs','aria-label':t('navigation')},...tabs.map(id=>h('button',{key:id,type:'button',disabled:busy,className:tab===id?'of-tab of-selected':'of-tab','aria-current':tab===id?'page':undefined,onClick:()=>{setTab(id);setOutput(null);setNotice(null);}},t(`tab.${id}`)))),
      h('div',{className:'of-feedback','aria-live':'polite','aria-atomic':true},busy && h('p',{role:'status'},t('pending')),notice && h('div',{className:notice.kind==='error'?'of-alert of-error':'of-alert of-good',role:notice.kind==='error'?'alert':'status'},notice.kind==='error' ? h(React.Fragment,null,h('strong',null,t(Object.hasOwn(dictionaries.en,`error.${notice.code}`)?`error.${notice.code}`:'error.generic')),notice.message && h('span',null,` — ${notice.message}`),h('code',null,notice.code)) : t(notice.key))),
      status && !app.ready(tab==='weixin'?'native':tab==='qq'?'social':tab==='douyin'?'social':tab) && !['overview','advanced'].includes(tab) && h('p',{className:'of-note'},t('service.missingHint')),
      h('div',{className:'of-panel',key:tab},panels[tab]()),output && h('details',{className:'of-result'},h('summary',null,t('result')),h('pre',null,JSON.stringify(output,null,2))));
  }
  return { inject:['slots','locale'], apply(ctx) {
    ctx.effect(()=>ctx.locale.register(NS,dictionaries));
    const t = ctx.locale.bind(NS);
    ctx.slots.inject('settings.section',()=>ctx.slots.register({name:'settings.section',id:'one-fish',order:75,locale:NS,label:()=>t('title')},()=>h(Page,{ctx})));
  } };
}
