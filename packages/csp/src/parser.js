let safemap = new WeakMap()
let globals = new Set()

Object.getOwnPropertyNames(globalThis).forEach(key => {
    // Prevent Chrome and Safari deprecation warning...
    if (key === "styleMedia" || key === "sharedStorage") return

    let value

    try {
        value = globalThis[key]
    } catch {
        // Some globals throw when accessed in sandboxed contexts...
        return
    }

    globals.add(value)
})

const dangerousKeywords = new Set([
    'constructor', 'prototype', '__proto__',
    '__defineGetter__', '__defineSetter__',
    '__lookupGetter__', '__lookupSetter__',
    'setHTML', 'setHTMLUnsafe',
    'insertAdjacentHTML', 'insertAdjacentElement', 'insertAdjacentText',
    'setAttribute', 'setAttributeNS',
    'setAttributeNode', 'setAttributeNodeNS',
    'createElement', 'createElementNS',
    'createDocumentFragment', 'createContextualFragment',
    'appendChild', 'insertBefore', 'replaceChild',
])

class Token {
    constructor(type, value, start, end) {
        this.type = type;
        this.value = value;
        this.start = start;
        this.end = end;
    }
}

// Token types allowed as a property or method name (object key, or after `.`)
const IDENTIFIER_NAME_TYPES = ['IDENTIFIER', 'KEYWORD', 'BOOLEAN', 'NULL', 'UNDEFINED'];

class Tokenizer {
    constructor(input) {
        this.input = input;
        this.position = 0;
        this.tokens = [];
    }

    tokenize() {
        while (this.position < this.input.length) {
            this.skipWhitespace();
            if (this.position >= this.input.length) break;

            const char = this.input[this.position];

            if (this.isDigit(char) || (char === '.' && this.isDigit(this.peek()))) {
                this.readNumber();
            } else if (this.isAlpha(char) || char === '_' || char === '$') {
                this.readIdentifierOrKeyword();
            } else if (char === '"' || char === "'") {
                this.readString();
            } else if (char === '/' && this.peek() === '/') {
                this.skipLineComment();
            } else {
                this.readOperatorOrPunctuation();
            }
        }

        this.tokens.push(new Token('EOF', null, this.position, this.position));
        return this.tokens;
    }

    skipWhitespace() {
        while (this.position < this.input.length && /\s/.test(this.input[this.position])) {
            this.position++;
        }
    }

    skipLineComment() {
        while (this.position < this.input.length && this.input[this.position] !== '\n') {
            this.position++;
        }
    }

    isDigit(char) {
        return /[0-9]/.test(char);
    }

    isHexDigit(char) {
        return /[0-9a-fA-F]/.test(char);
    }

    isAlpha(char) {
        return /[a-zA-Z]/.test(char);
    }

    isAlphaNumeric(char) {
        return /[a-zA-Z0-9_$]/.test(char);
    }

    peek(offset = 1) {
        return this.input[this.position + offset] || '';
    }

    readNumber() {
        const start = this.position;
        let raw

        if (this.input[this.position] === '0' && /[xXbBoO]/.test(this.peek())) {
            const prefix = this.peek();
            const digitTest = prefix === 'x' || prefix === 'X'
                ? char => this.isHexDigit(char)
                : prefix === 'b' || prefix === 'B'
                    ? char => char === '0' || char === '1'
                    : char => /[0-7]/.test(char)

            this.position += 2
            raw = this.input.slice(start, this.position) + this.consumeDigitSequence(digitTest)

            if (raw.length === 2) {
                throw new Error(`Invalid number starting at position ${start}`)
            }
        } else {
            const startsWithDot = this.input[this.position] === '.'

            if (startsWithDot) {
                raw = '.'
                this.position++
                raw += this.consumeDigitSequence(char => this.isDigit(char))
            } else {
                raw = this.consumeDigitSequence(char => this.isDigit(char))
            }

            if (! startsWithDot && this.input[this.position] === '.') {
                raw += '.'
                this.position++

                if (this.isDigit(this.input[this.position])) {
                    raw += this.consumeDigitSequence(char => this.isDigit(char))
                }
            }

            if (this.input[this.position] === 'e' || this.input[this.position] === 'E') {
                const exponentStart = this.position
                let exponent = this.input[this.position]
                this.position++

                if (this.input[this.position] === '+' || this.input[this.position] === '-') {
                    exponent += this.input[this.position]
                    this.position++
                }

                if (this.isDigit(this.input[this.position])) {
                    raw += exponent + this.consumeDigitSequence(char => this.isDigit(char))
                } else {
                    this.position = exponentStart
                }
            }
        }

        const value = Number(raw.replace(/_/g, ''))

        this.tokens.push(new Token('NUMBER', value, start, this.position));
    }

    consumeDigitSequence(isValidDigit) {
        const start = this.position

        if (! isValidDigit(this.input[this.position])) {
            return ''
        }

        this.position++

        while (this.position < this.input.length) {
            const char = this.input[this.position]

            if (isValidDigit(char)) {
                this.position++
            } else if (char === '_'
                && isValidDigit(this.input[this.position + 1])) {
                this.position += 2
            } else {
                break
            }
        }

        return this.input.slice(start, this.position)
    }

    readIdentifierOrKeyword() {
        const start = this.position;

        while (this.position < this.input.length && this.isAlphaNumeric(this.input[this.position])) {
            this.position++;
        }

        const value = this.input.slice(start, this.position);
        const keywords = ['true', 'false', 'null', 'undefined', 'new', 'typeof', 'void', 'delete', 'in', 'instanceof'];

        if (keywords.includes(value)) {
            if (value === 'true' || value === 'false') {
                this.tokens.push(new Token('BOOLEAN', value === 'true', start, this.position));
            } else if (value === 'null') {
                this.tokens.push(new Token('NULL', null, start, this.position));
            } else if (value === 'undefined') {
                this.tokens.push(new Token('UNDEFINED', undefined, start, this.position));
            } else {
                this.tokens.push(new Token('KEYWORD', value, start, this.position));
            }
        } else {
            this.tokens.push(new Token('IDENTIFIER', value, start, this.position));
        }
    }

    readString() {
        const start = this.position;
        const quote = this.input[this.position];
        this.position++; // Skip opening quote

        let value = '';
        let escaped = false;

        while (this.position < this.input.length) {
            const char = this.input[this.position];

            if (escaped) {
                switch (char) {
                    case 'n': value += '\n'; break;
                    case 't': value += '\t'; break;
                    case 'r': value += '\r'; break;
                    case '\\': value += '\\'; break;
                    case quote: value += quote; break;
                    case 'u': {
                        const codeUnit = this.input.slice(this.position + 1, this.position + 5);

                        if (/^[0-9a-fA-F]{4}$/.test(codeUnit)) {
                            value += String.fromCharCode(parseInt(codeUnit, 16));
                            this.position += 4;
                        } else {
                            value += char;
                        }

                        break;
                    }
                    default: value += char;
                }
                escaped = false;
            } else if (char === '\\') {
                escaped = true;
            } else if (char === quote) {
                this.position++; // Skip closing quote
                this.tokens.push(new Token('STRING', value, start, this.position));
                return;
            } else {
                value += char;
            }

            this.position++;
        }

        throw new Error(`Unterminated string starting at position ${start}`);
    }

    readOperatorOrPunctuation() {
        const start = this.position;
        const char = this.input[this.position];
        const next = this.peek();
        const nextNext = this.peek(2);

        // Three-character operators
        if (char === '=' && next === '=' && nextNext === '=') {
            this.position += 3;
            this.tokens.push(new Token('OPERATOR', '===', start, this.position));
        } else if (char === '!' && next === '=' && nextNext === '=') {
            this.position += 3;
            this.tokens.push(new Token('OPERATOR', '!==', start, this.position));
        }
        // Two-character operators
        else if (char === '=' && next === '=') {
            this.position += 2;
            this.tokens.push(new Token('OPERATOR', '==', start, this.position));
        } else if (char === '!' && next === '=') {
            this.position += 2;
            this.tokens.push(new Token('OPERATOR', '!=', start, this.position));
        } else if (char === '<' && next === '=') {
            this.position += 2;
            this.tokens.push(new Token('OPERATOR', '<=', start, this.position));
        } else if (char === '>' && next === '=') {
            this.position += 2;
            this.tokens.push(new Token('OPERATOR', '>=', start, this.position));
        } else if (char === '&' && next === '&') {
            this.position += 2;
            this.tokens.push(new Token('OPERATOR', '&&', start, this.position));
        } else if (char === '|' && next === '|') {
            this.position += 2;
            this.tokens.push(new Token('OPERATOR', '||', start, this.position));
        } else if (char === '+' && next === '+') {
            this.position += 2;
            this.tokens.push(new Token('OPERATOR', '++', start, this.position));
        } else if (char === '-' && next === '-') {
            this.position += 2;
            this.tokens.push(new Token('OPERATOR', '--', start, this.position));
        }
        // Single-character operators and punctuation
        else {
            this.position++;
            const type = '()[]{},.;:?'.includes(char) ? 'PUNCTUATION' : 'OPERATOR';
            this.tokens.push(new Token(type, char, start, this.position));
        }
    }
}

class Parser {
    constructor(tokens) {
        this.tokens = tokens;
        this.position = 0;
    }

    parse() {
        if (this.isAtEnd()) {
            throw new Error('Empty expression');
        }
        const expr = this.parseExpression();

        // Allow optional trailing semicolon
        this.match('PUNCTUATION', ';');

        if (!this.isAtEnd()) {
            throw new Error(`Unexpected token: ${this.current().value}`);
        }
        return expr;
    }

    parseExpression() {
        const binaryPrecedence = {
            '||': 3,
            '&&': 4,
            '==': 5,
            '!=': 5,
            '===': 5,
            '!==': 5,
            '<': 6,
            '>': 6,
            '<=': 6,
            '>=': 6,
            '+': 7,
            '-': 7,
            '*': 8,
            '/': 8,
            '%': 8,
        }
        const assignmentPrecedence = 1
        const ternaryPrecedence = 2
        const unaryPrecedence = 9

        const frames = [{
            minPrecedence: 0,
            stage: 'left',
            left: null,
        }]
        let value

        const pushExpression = (minPrecedence, parentStage) => {
            frames[frames.length - 1].stage = parentStage
            frames.push({
                minPrecedence,
                stage: 'left',
                left: null,
            })
        }

        const finishArray = frame => {
            frame.left = {
                type: 'ArrayExpression',
                elements: frame.elements,
            }
            frame.stage = 'after'
        }

        const finishObject = frame => {
            frame.left = {
                type: 'ObjectExpression',
                properties: frame.properties,
            }
            frame.stage = 'after'
        }

        while (frames.length > 0) {
            const frame = frames[frames.length - 1]
            const token = this.current()

            if (frame.stage === 'left') {
                if (token.type === 'OPERATOR' && ['++', '--', '!', '-', '+'].includes(token.value)) {
                    this.advance()
                    frame.operator = token.value
                    pushExpression(unaryPrecedence, 'prefix')
                    continue
                }

                if (this.match('NUMBER')) {
                    frame.left = { type: 'Literal', value: this.previous().value }
                    frame.stage = 'after'
                    continue
                }

                if (this.match('STRING')) {
                    frame.left = { type: 'Literal', value: this.previous().value }
                    frame.stage = 'after'
                    continue
                }

                if (this.match('BOOLEAN')) {
                    frame.left = { type: 'Literal', value: this.previous().value }
                    frame.stage = 'after'
                    continue
                }

                if (this.match('NULL')) {
                    frame.left = { type: 'Literal', value: null }
                    frame.stage = 'after'
                    continue
                }

                if (this.match('UNDEFINED')) {
                    frame.left = { type: 'Literal', value: undefined }
                    frame.stage = 'after'
                    continue
                }

                if (this.match('IDENTIFIER')) {
                    frame.left = { type: 'Identifier', name: this.previous().value }
                    frame.stage = 'after'
                    continue
                }

                if (this.match('PUNCTUATION', '(')) {
                    pushExpression(0, 'group')
                    continue
                }

                if (this.match('PUNCTUATION', '[')) {
                    frame.elements = []
                    frame.stage = 'arrayStart'
                    continue
                }

                if (this.match('PUNCTUATION', '{')) {
                    frame.properties = []
                    frame.stage = 'objectKey'
                    continue
                }

                throw new Error(`Unexpected token: ${token.type} "${token.value}"`)
            }

            if (frame.stage === 'prefix') {
                frame.left = frame.operator === '++' || frame.operator === '--'
                    ? {
                        type: 'UpdateExpression',
                        operator: frame.operator,
                        argument: value,
                        prefix: true,
                    }
                    : {
                        type: 'UnaryExpression',
                        operator: frame.operator,
                        argument: value,
                        prefix: true,
                    }
                frame.stage = 'after'
                continue
            }

            if (frame.stage === 'group') {
                this.consume('PUNCTUATION', ')')
                frame.left = value
                frame.stage = 'after'
                continue
            }

            if (frame.stage === 'binary') {
                frame.left = {
                    type: 'BinaryExpression',
                    operator: frame.operator,
                    left: frame.left,
                    right: value,
                }
                frame.stage = 'after'
                continue
            }

            if (frame.stage === 'assignment') {
                if (frame.left.type !== 'Identifier' && frame.left.type !== 'MemberExpression') {
                    throw new Error('Invalid assignment target')
                }

                frame.left = {
                    type: 'AssignmentExpression',
                    left: frame.left,
                    operator: '=',
                    right: value,
                }
                frame.stage = 'after'
                continue
            }

            if (frame.stage === 'ternaryConsequent') {
                frame.consequent = value
                this.consume('PUNCTUATION', ':')
                pushExpression(0, 'ternaryAlternate')
                continue
            }

            if (frame.stage === 'ternaryAlternate') {
                frame.left = {
                    type: 'ConditionalExpression',
                    test: frame.test,
                    consequent: frame.consequent,
                    alternate: value,
                }
                frame.stage = 'after'
                continue
            }

            if (frame.stage === 'callStart') {
                if (this.match('PUNCTUATION', ')')) {
                    frame.left = {
                        type: 'CallExpression',
                        callee: frame.left,
                        arguments: frame.args,
                    }
                    frame.stage = 'after'
                    continue
                }

                pushExpression(0, 'callArgument')
                continue
            }

            if (frame.stage === 'callArgument') {
                frame.args.push(value)

                if (this.match('PUNCTUATION', ',')) {
                    pushExpression(0, 'callArgument')
                    continue
                }

                this.consume('PUNCTUATION', ')')
                frame.left = {
                    type: 'CallExpression',
                    callee: frame.left,
                    arguments: frame.args,
                }
                frame.stage = 'after'
                continue
            }

            if (frame.stage === 'computed') {
                this.consume('PUNCTUATION', ']')
                frame.left = {
                    type: 'MemberExpression',
                    object: frame.object,
                    property: value,
                    computed: true,
                }
                frame.stage = 'after'
                continue
            }

            if (frame.stage === 'arrayStart') {
                if (this.match('PUNCTUATION', ']')) {
                    finishArray(frame)
                    continue
                }

                pushExpression(0, 'arrayElement')
                continue
            }

            if (frame.stage === 'arrayElement') {
                frame.elements.push(value)

                if (this.match('PUNCTUATION', ',')) {
                    if (this.match('PUNCTUATION', ']')) {
                        finishArray(frame)
                    } else {
                        pushExpression(0, 'arrayElement')
                    }
                    continue
                }

                this.consume('PUNCTUATION', ']')
                finishArray(frame)
                continue
            }

            if (frame.stage === 'objectKey') {
                if (this.match('PUNCTUATION', '}')) {
                    finishObject(frame)
                    continue
                }

                if (this.match('STRING')) {
                    frame.key = {
                        node: { type: 'Literal', value: this.previous().value },
                        computed: false,
                    }
                    frame.stage = 'objectColon'
                    continue
                }

                if (this.checkIdentifierName()) {
                    frame.key = {
                        node: { type: 'Identifier', name: this.consumeIdentifierName() },
                        computed: false,
                    }
                    frame.stage = 'objectColon'
                    continue
                }

                if (this.match('PUNCTUATION', '[')) {
                    pushExpression(0, 'objectComputedKey')
                    continue
                }

                throw new Error('Expected property key')
            }

            if (frame.stage === 'objectComputedKey') {
                this.consume('PUNCTUATION', ']')
                frame.key = {
                    node: value,
                    computed: true,
                }
                frame.stage = 'objectColon'
                continue
            }

            if (frame.stage === 'objectColon') {
                this.consume('PUNCTUATION', ':')
                pushExpression(0, 'objectValue')
                continue
            }

            if (frame.stage === 'objectValue') {
                frame.properties.push({
                    type: 'Property',
                    key: frame.key.node,
                    value,
                    computed: frame.key.computed,
                    shorthand: false,
                })
                frame.key = null

                if (this.match('PUNCTUATION', ',')) {
                    if (this.match('PUNCTUATION', '}')) {
                        finishObject(frame)
                    } else {
                        frame.stage = 'objectKey'
                    }
                    continue
                }

                this.consume('PUNCTUATION', '}')
                finishObject(frame)
                continue
            }

            if (frame.stage !== 'after') {
                throw new Error(`Unknown parser state: ${frame.stage}`)
            }

            if (this.match('PUNCTUATION', '.')) {
                frame.left = {
                    type: 'MemberExpression',
                    object: frame.left,
                    property: {
                        type: 'Identifier',
                        name: this.consumeIdentifierName(),
                    },
                    computed: false,
                }
                continue
            }

            if (this.match('PUNCTUATION', '(')) {
                frame.args = []
                frame.stage = 'callStart'
                continue
            }

            if (this.match('PUNCTUATION', '[')) {
                frame.object = frame.left
                pushExpression(0, 'computed')
                continue
            }

            if (this.match('OPERATOR', '++', '--')) {
                frame.left = {
                    type: 'UpdateExpression',
                    operator: this.previous().value,
                    argument: frame.left,
                    prefix: false,
                }
                continue
            }

            if (token.type === 'PUNCTUATION' && token.value === '?' && ternaryPrecedence >= frame.minPrecedence) {
                this.advance()
                frame.test = frame.left
                pushExpression(0, 'ternaryConsequent')
                continue
            }

            if (token.type === 'OPERATOR' && token.value === '=' && assignmentPrecedence >= frame.minPrecedence) {
                this.advance()
                frame.operator = token.value
                pushExpression(assignmentPrecedence, 'assignment')
                continue
            }

            if (token.type === 'OPERATOR' && binaryPrecedence[token.value] !== undefined) {
                const precedence = binaryPrecedence[token.value]

                if (precedence >= frame.minPrecedence) {
                    this.advance()
                    frame.operator = token.value
                    pushExpression(precedence + 1, 'binary')
                    continue
                }
            }

            frames.pop()
            value = frame.left
        }

        return value
    }

    match(...args) {
        for (let i = 0; i < args.length; i++) {
            const arg = args[i];
            if (i === 0 && args.length > 1) {
                // First arg is type when multiple args provided
                const type = arg;
                for (let j = 1; j < args.length; j++) {
                    if (this.check(type, args[j])) {
                        this.advance();
                        return true;
                    }
                }
                return false;
            } else if (args.length === 1) {
                // Single arg is just type
                if (this.checkType(arg)) {
                    this.advance();
                    return true;
                }
                return false;
            }
        }
        return false;
    }

    check(type, value) {
        if (this.isAtEnd()) return false;
        if (value !== undefined) {
            return this.current().type === type && this.current().value === value;
        }
        return this.current().type === type;
    }

    checkType(type) {
        if (this.isAtEnd()) return false;
        return this.current().type === type;
    }

    advance() {
        if (!this.isAtEnd()) this.position++;
        return this.previous();
    }

    isAtEnd() {
        return this.current().type === 'EOF';
    }

    current() {
        return this.tokens[this.position];
    }

    previous() {
        return this.tokens[this.position - 1];
    }

    consume(type, value) {
        if (value !== undefined) {
            if (this.check(type, value)) return this.advance();
            throw new Error(`Expected ${type} "${value}" but got ${this.current().type} "${this.current().value}"`);
        }
        if (this.check(type)) return this.advance();
        throw new Error(`Expected ${type} but got ${this.current().type} "${this.current().value}"`);
    }

    checkIdentifierName() {
        if (this.isAtEnd()) return false;
        return IDENTIFIER_NAME_TYPES.includes(this.current().type);
    }

    consumeIdentifierName() {
        if (!this.checkIdentifierName()) {
            throw new Error(`Expected an identifier name but got ${this.current().type} "${this.current().value}"`);
        }

        const token = this.advance();

        switch (token.type) {
            case 'BOOLEAN': return token.value ? 'true' : 'false';
            case 'NULL': return 'null';
            case 'UNDEFINED': return 'undefined';
            default: return token.value;
        }
    }
}

class Evaluator {
    evaluate({ node, scope = {}, context = null, forceBindingRootScopeToFunctions = true }) {
        const frames = [{
            node,
            scope,
            context,
            forceBindingRootScopeToFunctions,
            stage: 'start',
        }]
        let result

        const push = (node, stage = 'start') => {
            frames.push({
                node,
                scope,
                context,
                forceBindingRootScopeToFunctions,
                stage,
            })
        }

        const complete = value => {
            frames.pop()
            result = value
        }

        const completeMemberRead = (frame, property) => {
            property = this.checkForDangerousKeywords(property)

            let memberValue = frame.objectValue[property]

            this.checkForDangerousValues(memberValue)

            if (typeof memberValue === 'function') {
                if (forceBindingRootScopeToFunctions) {
                    memberValue = memberValue.bind(scope)
                } else {
                    memberValue = memberValue.bind(frame.objectValue)
                }
            }

            complete(memberValue)
        }

        const completeCall = frame => {
            let returnValue

            if (frame.callKind === 'member') {
                frame.prop = this.checkForDangerousKeywords(frame.prop)

                let func = frame.objectValue[frame.prop]
                if (typeof func !== 'function') {
                    throw new Error('Value is not a function');
                }

                this.checkForDangerousValues(func)

                returnValue = func.apply(frame.objectValue, frame.args)
            } else if (frame.callKind === 'direct') {
                if (frame.func === undefined && ! (frame.name in scope)) {
                    throw new Error(`Undefined variable: ${frame.name}`);
                }

                if (typeof frame.func !== 'function') {
                    throw new Error('Value is not a function');
                }

                this.checkForDangerousValues(frame.func)

                returnValue = frame.func.apply(frame.thisValue, frame.args)
            } else {
                if (typeof frame.func !== 'function') {
                    throw new Error('Value is not a function');
                }

                this.checkForDangerousValues(frame.func)

                returnValue = frame.func.apply(context, frame.args)
            }

            this.checkForDangerousValues(returnValue)

            complete(returnValue)
        }

        const completeMemberAssignment = (frame, property) => {
            if (this.isDOMObject(frame.objectValue)) {
                throw new Error('Property assignments on DOM objects are prohibited in the CSP build');
            }

            frame.objectValue[this.checkForDangerousKeywords(property)] = frame.assignedValue

            complete(frame.assignedValue)
        }

        const completeMemberUpdate = (frame, property) => {
            if (this.isDOMObject(frame.objectValue)) {
                throw new Error('Property assignments on DOM objects are prohibited in the CSP build');
            }

            property = this.checkForDangerousKeywords(property)

            const oldValue = frame.objectValue[property]
            const newValue = frame.node.operator === '++'
                ? oldValue + 1
                : oldValue - 1

            frame.objectValue[property] = newValue

            complete(frame.node.prefix ? newValue : oldValue)
        }

        while (frames.length > 0) {
            const frame = frames[frames.length - 1]
            const node = frame.node

            switch (node.type) {
                case 'Literal':
                    complete(node.value)
                    break;

                case 'Identifier': {
                    this.checkForDangerousKeywords(node.name)

                    if (! (node.name in scope)) {
                        throw new Error(`Undefined variable: ${node.name}`);
                    }

                    let value = scope[node.name];

                    this.checkForDangerousValues(value)

                    if (typeof value === 'function') {
                        value = value.bind(scope);
                    }

                    complete(value)
                    break;
                }

                case 'MemberExpression':
                    if (frame.stage === 'start') {
                        frame.stage = 'object'
                        push(node.object)
                        break
                    }

                    if (frame.stage === 'object') {
                        frame.objectValue = result

                        if (frame.objectValue == null) {
                            throw new Error('Cannot read property of null or undefined');
                        }

                        if (node.computed) {
                            frame.stage = 'property'
                            push(node.property)
                        } else {
                            completeMemberRead(frame, node.property.name)
                        }
                        break
                    }

                    completeMemberRead(frame, result)
                    break;

                case 'CallExpression':
                    if (frame.stage === 'start') {
                        frame.args = []
                        frame.argIndex = 0

                        if (node.callee.type === 'MemberExpression') {
                            frame.callKind = 'member'
                            frame.stage = 'callObject'
                            push(node.callee.object)
                            break
                        }

                        if (node.callee.type === 'Identifier') {
                            const name = node.callee.name

                            this.checkForDangerousKeywords(name)

                            if (! (name in scope)) {
                                throw new Error(`Undefined variable: ${name}`);
                            }

                            frame.callKind = 'direct'
                            frame.name = name
                            frame.func = scope[name]
                            frame.thisValue = context !== null ? context : scope
                            frame.stage = 'argsStart'
                            break
                        }

                        frame.callKind = 'evaluated'
                        frame.stage = 'callCallee'
                        push(node.callee)
                        break
                    }

                    if (frame.stage === 'callObject') {
                        frame.objectValue = result

                        if (node.callee.computed) {
                            frame.stage = 'callProperty'
                            push(node.callee.property)
                        } else {
                            frame.prop = node.callee.property.name
                            frame.stage = 'argsStart'
                        }
                        break
                    }

                    if (frame.stage === 'callProperty') {
                        frame.prop = result
                        frame.stage = 'argsStart'
                        break
                    }

                    if (frame.stage === 'callCallee') {
                        frame.func = result
                        frame.stage = 'argsStart'
                        break
                    }

                    if (frame.stage === 'argsStart') {
                        if (frame.argIndex >= node.arguments.length) {
                            completeCall(frame)
                        } else {
                            frame.stage = 'argument'
                            push(node.arguments[frame.argIndex])
                        }
                        break
                    }

                    frame.args.push(result)
                    frame.argIndex++
                    frame.stage = 'argsStart'
                    break;

                case 'UnaryExpression':
                    if (frame.stage === 'start') {
                        frame.stage = 'argument'
                        push(node.argument)
                        break
                    }

                    switch (node.operator) {
                        case '!': complete(! result); break;
                        case '-': complete(- result); break;
                        case '+': complete(+ result); break;
                        default:
                            throw new Error(`Unknown unary operator: ${node.operator}`);
                    }
                    break;

                case 'UpdateExpression':
                    if (node.argument.type === 'Identifier') {
                        const name = node.argument.name;
                        this.checkForDangerousKeywords(name);
                        if (! (name in scope)) {
                            throw new Error(`Undefined variable: ${name}`);
                        }

                        const oldValue = scope[name];
                        const newValue = node.operator === '++'
                            ? oldValue + 1
                            : oldValue - 1
                        scope[name] = newValue;

                        complete(node.prefix ? newValue : oldValue);
                        break;
                    }

                    if (node.argument.type === 'MemberExpression') {
                        if (frame.stage === 'start') {
                            frame.stage = 'object'
                            push(node.argument.object)
                            break
                        }

                        if (frame.stage === 'object') {
                            frame.objectValue = result

                            if (node.argument.computed) {
                                frame.stage = 'property'
                                push(node.argument.property)
                            } else {
                                completeMemberUpdate(frame, node.argument.property.name)
                            }
                            break
                        }

                        completeMemberUpdate(frame, result)
                        break;
                    }

                    throw new Error('Invalid update expression target');

                case 'BinaryExpression':
                    if (frame.stage === 'start') {
                        frame.stage = 'left'
                        push(node.left)
                        break
                    }

                    if (frame.stage === 'left') {
                        frame.left = result

                        if (node.operator === '&&' && ! frame.left) {
                            complete(frame.left)
                            break
                        }

                        if (node.operator === '||' && frame.left) {
                            complete(frame.left)
                            break
                        }

                        frame.stage = 'right'
                        push(node.right)
                        break
                    }

                    switch (node.operator) {
                        case '&&':
                        case '||':
                            complete(result);
                            break;
                        case '+': complete(frame.left + result); break;
                        case '-': complete(frame.left - result); break;
                        case '*': complete(frame.left * result); break;
                        case '/': complete(frame.left / result); break;
                        case '%': complete(frame.left % result); break;
                        case '==': complete(frame.left == result); break;
                        case '!=': complete(frame.left != result); break;
                        case '===': complete(frame.left === result); break;
                        case '!==': complete(frame.left !== result); break;
                        case '<': complete(frame.left < result); break;
                        case '>': complete(frame.left > result); break;
                        case '<=': complete(frame.left <= result); break;
                        case '>=': complete(frame.left >= result); break;
                        default:
                            throw new Error(`Unknown binary operator: ${node.operator}`);
                    }
                    break;

                case 'ConditionalExpression':
                    if (frame.stage === 'start') {
                        frame.stage = 'test'
                        push(node.test)
                        break
                    }

                    if (frame.stage === 'test') {
                        frame.stage = 'branch'
                        push(result ? node.consequent : node.alternate)
                        break
                    }

                    complete(result)
                    break;

                case 'AssignmentExpression':
                    if (frame.stage === 'start') {
                        frame.stage = 'right'
                        push(node.right)
                        break
                    }

                    if (frame.stage === 'right') {
                        frame.assignedValue = result

                        if (node.left.type === 'Identifier') {
                            this.checkForDangerousKeywords(node.left.name);
                            scope[node.left.name] = frame.assignedValue;
                            complete(frame.assignedValue);
                            break
                        }

                        if (node.left.type === 'MemberExpression') {
                            frame.stage = 'object'
                            push(node.left.object)
                            break
                        }

                        throw new Error('Invalid assignment target');
                    }

                    if (frame.stage === 'object') {
                        frame.objectValue = result

                        if (node.left.computed) {
                            frame.stage = 'property'
                            push(node.left.property)
                        } else {
                            completeMemberAssignment(frame, node.left.property.name)
                        }
                        break
                    }

                    completeMemberAssignment(frame, result)
                    break;

                case 'ArrayExpression':
                    if (frame.stage === 'start') {
                        frame.array = []
                        frame.index = 0
                        frame.stage = 'next'
                        break
                    }

                    if (frame.stage === 'next') {
                        if (frame.index >= node.elements.length) {
                            complete(frame.array)
                        } else {
                            frame.stage = 'element'
                            push(node.elements[frame.index])
                        }
                        break
                    }

                    frame.array.push(result)
                    frame.index++
                    frame.stage = 'next'
                    break;

                case 'ObjectExpression':
                    if (frame.stage === 'start') {
                        frame.object = {}
                        frame.index = 0
                        frame.stage = 'next'
                        break
                    }

                    if (frame.stage === 'next') {
                        if (frame.index >= node.properties.length) {
                            complete(frame.object)
                            break
                        }

                        frame.property = node.properties[frame.index]

                        if (frame.property.computed) {
                            frame.stage = 'computedKey'
                            push(frame.property.key)
                        } else {
                            frame.key = frame.property.key.type === 'Identifier'
                                ? frame.property.key.name
                                : frame.property.key.value
                            frame.stage = 'value'
                            push(frame.property.value)
                        }
                        break
                    }

                    if (frame.stage === 'computedKey') {
                        frame.key = result
                        frame.stage = 'value'
                        push(frame.property.value)
                        break
                    }

                    frame.object[frame.key] = result
                    frame.index++
                    frame.stage = 'next'
                    break;

                default:
                    throw new Error(`Unknown node type: ${node.type}`);
            }
        }

        return result
    }

    isDOMObject(obj) {
        if (typeof Node !== 'undefined' && obj instanceof Node) return true
        if (typeof CSSStyleDeclaration !== 'undefined' && obj instanceof CSSStyleDeclaration) return true
        if (typeof DOMStringMap !== 'undefined' && obj instanceof DOMStringMap) return true
        if (typeof DOMTokenList !== 'undefined' && obj instanceof DOMTokenList) return true
        if (typeof NamedNodeMap !== 'undefined' && obj instanceof NamedNodeMap) return true

        // Catch host DOM/SVG/CSS interface objects not enumerated above.
        let ctor = obj != null && obj.constructor
        if (ctor && typeof ctor.name === 'string' && /^(SVG|CSS|DOM)[A-Z]/.test(ctor.name)) return true

        return false
    }

    // Returns the key as the property access will see it, so callers check and
    // use the same value.
    checkForDangerousKeywords(keyword) {
        if (typeof keyword !== 'symbol') keyword = String(keyword)

        if (dangerousKeywords.has(keyword)) {
            throw new Error(`Accessing "${keyword}" is prohibited in the CSP build`)
        }

        return keyword
    }

    checkForDangerousValues(prop) {
        if (prop === null) {
            return
        }

        if (typeof prop !== 'object' && typeof prop !== 'function') {
            return
        }

        if (safemap.has(prop)) {
            return
        }

        if ((typeof HTMLIFrameElement !== 'undefined' && prop instanceof HTMLIFrameElement)
            || (typeof HTMLScriptElement !== 'undefined' && prop instanceof HTMLScriptElement)
            || (typeof SVGScriptElement !== 'undefined' && prop instanceof SVGScriptElement)) {
            throw new Error('Accessing iframes and scripts is prohibited in the CSP build')
        }

        if (typeof Document !== 'undefined' && prop instanceof Document) {
            throw new Error('Accessing document objects is prohibited in the CSP build')
        }

        if (globals.has(prop)) {
            throw new Error('Accessing global variables is prohibited in the CSP build')
        }

        safemap.set(prop, true)

        return true
    }
}

const runtimeFunctionCache = new Map()
const fallbackRuntimeFunctionCache = new Map()

export function generateRuntimeFunction(expression, options = {}) {
    const cache = options.fallbackToExpression
        ? fallbackRuntimeFunctionCache
        : runtimeFunctionCache

    if (cache.has(expression)) {
        return cache.get(expression)
    }

    try {
        const tokenizer = new Tokenizer(expression);
        const tokens = tokenizer.tokenize();
        const parser = new Parser(tokens);
        const ast = parser.parse();
        const evaluator = new Evaluator();

        const runtimeFunction = function(options = {}) {
            const { scope = {}, context = null, forceBindingRootScopeToFunctions = false } = options;
            // Use the scope directly - mutations are expected for assignments
            return evaluator.evaluate({ node: ast, scope, context, forceBindingRootScopeToFunctions });
        };

        cache.set(expression, runtimeFunction)

        return runtimeFunction
    } catch (error) {
        if (options.fallbackToExpression) {
            const fallback = () => expression

            cache.set(expression, fallback)

            return fallback
        }

        throw new Error(`CSP Parser Error: ${error.message}`);
    }
}

export function clearRuntimeFunctionCache() {
    runtimeFunctionCache.clear()
    fallbackRuntimeFunctionCache.clear()
}

// Also export the individual components for testing
export { Tokenizer, Parser, Evaluator };
