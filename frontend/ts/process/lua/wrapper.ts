/**
 * Wraps user Lua script code with RisuAI's standard JSON helpers, async bridge, and edit listeners.
 * 사용자 Lua 스크립트 코드를 RisuAI 표준 JSON 헬퍼, 비동기 브리지, 편집 리스너로 감쌉니다.
 */
const LUA_WRAPPER_PART_1 = `
json = require 'json'

local function safeJsonDecode(raw)
    if type(raw) ~= 'string' or raw == '' then
        return nil
    end
    return json.decode(raw)
end

function getChat(id, index)
    return json.decode(getChatMain(id, index))
end

function getFullChat(id)
    return json.decode(getFullChatMain(id))
end

function getRecentChats(id, count)
    return json.decode(getRecentChatsMain(id, count))
end

function setFullChat(id, value)
    setFullChatMain(id, json.encode(value))
end

function log(value)
    logMain(json.encode(value))
end

function getLoreBooks(id, search)
    return json.decode(getLoreBooksMain(id, search))
end

function getModuleSandbox(id)
    return json.decode(getModuleSandboxMain(id))
end


function loadLoreBooks(id, reserve)
    return safeJsonDecode(loadLoreBooksMain(id, reserve):await())
end

function LLM(id, prompt, useMultimodal, options)
    useMultimodal = useMultimodal or false
    options = options or {}
    return safeJsonDecode(LLMMain(id, json.encode(prompt), useMultimodal, json.encode(options)):await())
`;

const LUA_WRAPPER_PART_2 = `end

function axLLM(id, prompt, useMultimodal, options)
    useMultimodal = useMultimodal or false
    options = options or {}
    return safeJsonDecode(axLLMMain(id, json.encode(prompt), useMultimodal, json.encode(options)):await())
end

function setAuthorsNote(id, content)
    return setAuthorsNoteMain(id, content):await()
end

function getCharacterImage(id)
    return getCharacterImageMain(id):await()
end

function getPersonaImage(id)
    return getPersonaImageMain(id):await()
end

local editRequestFuncs = {}
local editDisplayFuncs = {}
local editInputFuncs = {}
local editOutputFuncs = {}

function listenEdit(type, func)
    if type == 'editRequest' then
        editRequestFuncs[#editRequestFuncs + 1] = func
        return
    end

    if type == 'editDisplay' then
        editDisplayFuncs[#editDisplayFuncs + 1] = func
        return
    end

    if type == 'editInput' then
        editInputFuncs[#editInputFuncs + 1] = func
        return
    end
`;

const LUA_WRAPPER_PART_3 = `
    if type == 'editOutput' then
        editOutputFuncs[#editOutputFuncs + 1] = func
        return
    end

    throw('Invalid type')
end

function getState(id, name)
    local escapedName = "__"..name
    return safeJsonDecode(getChatVar(id, escapedName))
end

function setState(id, name, value)
    local escapedName = "__"..name
    setChatVar(id, escapedName, json.encode(value))
end

function setStateChanged(id, name, value)
    local escapedName = "__"..name
    return setChatVarChanged(id, escapedName, json.encode(value))
end

function async(callback)
    return function(...)
        local co = coroutine.create(callback)
        local safe, result = coroutine.resume(co, ...)

        return Promise.create(function(resolve, reject)
            local checkresult
            local step = function()
                if coroutine.status(co) == "dead" then
                    local send = safe and resolve or reject
                    return send(result)
                end

                safe, result = coroutine.resume(co)
                checkresult()
            end
`;

const LUA_WRAPPER_PART_4 = `
            checkresult = function()
                if safe and result == Promise.resolve(result) then
                    result:finally(step)
                else
                    step()
                end
            end

            checkresult()
        end)
    end
end

local function awaitIfPromise(val)
    if type(val) == 'userdata' and val == Promise.resolve(val) then
        return val:await()
    end
    return val
end

callListenMain = async(function(eventType, id, value, meta)
    local realValue = value
    local realMeta = json.decode(meta)

    if eventType == 'editDisplay' then
        local realValue = value
        for _, func in ipairs(editDisplayFuncs) do
            local output = awaitIfPromise(func(id, realValue, realMeta))
            local outputType = type(output)
            if outputType == 'string' then
                realValue = output
            else
                print('Error: Lua editDisplay must return a string, received ' .. outputType)
            end
        end
        return realValue
    end

    realValue = json.decode(value)

    if eventType == 'editRequest' then
        for _, func in ipairs(editRequestFuncs) do
            realValue = awaitIfPromise(func(id, realValue, realMeta))
        end
    end

`;

const LUA_WRAPPER_PART_5 = `    if eventType == 'editInput' then
        for _, func in ipairs(editInputFuncs) do
            realValue = awaitIfPromise(func(id, realValue, realMeta))
        end
    end

    if eventType == 'editOutput' then
        for _, func in ipairs(editOutputFuncs) do
            realValue = awaitIfPromise(func(id, realValue, realMeta))
        end
    end

    return json.encode(realValue)
end)

`;

export function luaCodeWrapper(code: string): string {
  return (
    LUA_WRAPPER_PART_1 +
    LUA_WRAPPER_PART_2 +
    LUA_WRAPPER_PART_3 +
    LUA_WRAPPER_PART_4 +
    LUA_WRAPPER_PART_5 +
    code +
    "\n"
  );
}
