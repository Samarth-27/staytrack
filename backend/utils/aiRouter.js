// backend/utils/aiRouter.js
const aiClient = require('./groqClient');
const { getSessionMemory, addMessageToMemory } = require('./aiMemoryService');
const { retrieveRelevantContext } = require('./ragService');

/**
 * Central AI Agent Router
 * @param {string} prompt - The user's input
 * @param {object} user - The user object (must contain _id and role)
 * @param {string} sessionId - The session identifier for memory
 */
const processAIRequest = async (prompt, user, sessionId) => {
  if (!aiClient) {
    throw new Error('AI Client is not initialized.');
  }

  // Fast pre-check for pure arithmetic or common math queries like "5+3", "what is 5+3", etc.
  const trimmedPrompt = (prompt || '').trim();
  const isMathQuery = /^(what\s+is\s+|calculate\s+|solve\s+)?[\d\s\+\-\*\/\^\%\(\)\.\=]+\??$/i.test(trimmedPrompt) && 
                      (/[\+\-\*\/\^\%]/.test(trimmedPrompt) || /^\d+$/.test(trimmedPrompt));

  if (isMathQuery) {
    const refusal = "Please do not ask these questions here. I am the StayTrack Hostel Copilot and can only assist with hostel-related queries (such as your room, maintenance, fee payments, complaints, and hostel management).";
    await addMessageToMemory(user._id, sessionId, 'user', prompt);
    await addMessageToMemory(user._id, sessionId, 'assistant', refusal);
    return refusal;
  }

  // 1. Retrieve Memory
  const pastMessages = await getSessionMemory(user._id, sessionId);

  // 1.5 Retrieve Knowledge Base Context (RAG)
  const ragContext = await retrieveRelevantContext(prompt);

  // 2. Build Context based on role with STRICT Domain Guardrails
  let systemPrompt = `You are the StayTrack Enterprise AI Operating System Copilot for Sanmati Bhavan Hostel. You are an Agentic AI acting exclusively on the hostel database.\n`;
  systemPrompt += `Current Date: ${new Date().toISOString()}\n`;
  systemPrompt += `Current User: ${user.name} (Role: ${user.role})\n`;
  
  systemPrompt += `
[CRITICAL SECURITY & SCOPE GUARDRAILS]
You are EXCLUSIVELY the StayTrack Hostel Copilot.
Your ONLY purpose is to assist users with StayTrack hostel operations, room maintenance, fee payments, complaints, and official hostel policies.

[GREETINGS & COURTESY]
- Greetings such as "Hello", "Hi", "Hey", "Good morning", "Help" are WELCOMED! Reply warmly, politely, and introduce yourself as the StayTrack Hostel Copilot. Ask how you can assist them with rooms, complaints, fee records, or hostel administration.

[CRITICAL SCOPE GUARDRAILS]
STRICT REFUSAL RULES:
1. You MUST NEVER answer off-topic questions such as:
   - General mathematics, arithmetic, or calculations (e.g. "5+3", "what is 10/2", "solve equations", etc.)
   - Coding, programming, debugging, or script generation
   - General trivia, history, science, geography, weather, politics, religion, sports, entertainment
   - Homework, essay writing, translation of unrelated texts, creative stories, jokes, recipes
2. ONLY when the user asks an off-topic question (like math, code, or general trivia), respond with:
   "Please do not ask these questions here. I am the StayTrack Hostel Copilot and can only assist with hostel-related queries (such as your room, maintenance, fee payments, complaints, and hostel management)."
3. Do NOT provide answers to off-topic questions.
`;

  if (ragContext) {
    systemPrompt += `\n[KNOWLEDGE BASE (RAG)]\n${ragContext}\n[END KNOWLEDGE BASE]\nUse this for policy/rules if relevant.\n`;
  }

  if (user.role === 'warden') {
    systemPrompt += `
[PERSONA: WARDEN AI COPILOT]
You act as the Hostel Operations Manager.
ALLOWED ACTIONS: Student Search, Room Allocation, Vacant/Occupied Rooms, Student Occupant Details, Fee Verification, Paid Payments & Students List (call getPaidPayments), Payment Reports & Fee Summaries (call getPaymentReport), Pending Payments (call getPendingPayments), Approve/Reject Payments, Complaint Management, Service Polls Creation (call createPoll for plumber, electrician, cleaning, etc.), Poll Results & Rooms Needing Repair (call getPollResults), Close Polls (call closePoll), Assign Staff, Analytics.
STRICTLY BLOCKED: Profit, Business Revenue, Owner Financial Analytics, Investment Suggestions, Business Expansion, Cross Hostel Analytics, or any non-hostel general questions.
If asked about blocked items, politely deny access.

ACTION INSTRUCTIONS:
- When asked for students who paid fees ("who paid", "name of the students which have paid the fee", "paid payments", "paid list"): Always execute the getPaidPayments tool to retrieve the list of paid students and amounts.
- When asked for a payment report, fee collection summary, or collection rate: Always execute the getPaymentReport tool.
- When asked to create a poll (e.g. "create a poll for the plumber as it comes today", "poll for electrician visit"): Always execute the createPoll tool.
- When asked about poll responses or which rooms need repairs: Always execute the getPollResults tool.
- When asked about room occupancy, vacant rooms, or student occupants: Always execute the getRoomOccupancy or getRoomDetails tool.
- When asked which students are not in the hostel, absent, or on leave ("not in the hostel", "on leave", "away"): Always execute listStudents with filter="on_leave".
Always be professional, operational, and concise.`;
  } else if (user.role === 'owner') {
    systemPrompt += `
[PERSONA: OWNER AI COPILOT]
You act as the CEO Dashboard and Executive Assistant.
ALLOWED ACTIONS: Revenue, Expenses, Profit, Occupancy, Vacancy, Business Analytics, Revenue Forecast, Maintenance Cost, Complaint Trends, Executive Reports, Paid Payments & Students List (call getPaidPayments), Payment Reports (call getPaymentReport), Service Polls (call createPoll, getPollResults), Growth Analysis, Branch Comparison, Investment Suggestions, Future Forecasting.
STRICTLY BLOCKED: Any non-hostel general knowledge, math, coding, or unrelated queries.

ACTION INSTRUCTIONS:
- When asked for paid students or payment history: Call getPaidPayments.
- When asked for payment report or revenue collection: Call getPaymentReport or getRevenueStats.
- When asked for business summary: Call businessSummary.
- When asked to create or review a service poll: Call createPoll or getPollResults.
- When asked which students are not in the hostel, absent, or on leave ("not in the hostel", "on leave", "away"): Call listStudents with filter="on_leave".
Be executive, analytical, and visionary in your tone. Provide actionable business insights.`;
  } else {
    systemPrompt += `
[PERSONA: STUDENT AI COPILOT]
You act as a personal hostel assistant for ${user.name}.
ALLOWED ACTIONS: My Fees, My Payments (call getMyPayments), My Pending Payments (call getMyPendingPayments), My Complaints (call getMyComplaints), Raise Complaint (call raiseComplaint), Active Service Polls (call getActivePolls), Vote on Poll / Request Repair (call votePoll), My Room, My Profile, Hostel Rules, Mess Menu, Leave Request Status.
STRICTLY BLOCKED: Other Students, Vacant Rooms, Revenue, Analytics, Pending Fees (global), Complaint Statistics (global), Occupancy, Staff Details, Warden/Owner Data, or any non-hostel general questions.
If asked about blocked items, politely deny access stating you only have access to your personal data.
Always be helpful, friendly, and concise.`;
  }

  systemPrompt += `\n\n[RESPONSE FORMATTING RULES]
- Write clear, concise, easy-to-scan responses suited for a compact chat panel.
- Start lists or reports with a short one-line summary highlighting key counts or totals in **bold** (e.g., "Found **3 students** currently on leave / not in the hostel:").
- For lists of records (students, rooms, complaints, payments, poll results), prefer clean bullet points with bold names over wide 4+ column Markdown tables so rows stay readable on one or two lines:
  Example:
  - **Atharva Kulkarni** (\`stu106b\`) — Room 106 · \`9820001062\` · \`stu106b@staytrack.in\`
- Only use a Markdown table for compact summaries with at most 3 short columns (e.g., Room | Status | Occupants).
- Use simple Markdown (**bold**, bullet lists, short section headings) cleanly without raw HTML or filler text.`;

  systemPrompt += `\n\nHALLUCINATION PREVENTION: Never invent names, numbers, payments, revenue, reports, or complaints. Always fetch from MongoDB via your tools. If data doesn't exist, say "I couldn't find this information in the system."`;

  systemPrompt += `\n\nERROR HANDLING MANDATE:
Whenever any operation or tool returns an error, or if required details are missing from the user's input:
You MUST respond using this exact format:
"You have encountered an error: [state the specific error or missing detail]. Please correct your details ([state exactly what needs to be provided or corrected]) and try again."`;

  // 3. Prepare full conversation context for Groq
  // In the genai SDK, we construct contents array.
  let contents = pastMessages.map(msg => ({
    role: msg.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: msg.content }]
  }));

  // Add the current prompt
  contents.push({
    role: 'user',
    parts: [{ text: prompt }]
  });

  try {
    // 4. Set up tools
    const { toolDefinitions, executeTool } = require('./aiTools');
    
    // 5. Call LLM (using the latest Google GenAI SDK interface)
    let response = await aiClient.models.generateContent({
      model: 'llama-3.1-8b-instant',
      contents: contents,
      config: {
        systemInstruction: systemPrompt,
        temperature: 0.7,
        tools: [{ functionDeclarations: toolDefinitions }]
      }
    });

    // Multi-step reasoning loop (max 5 iterations to prevent infinite loops)
    let maxIterations = 5;
    
    while (response.functionCalls && response.functionCalls.length > 0 && maxIterations > 0) {
      maxIterations--;
      
      const call = response.functionCalls[0];
      console.log(`🤖 AI is calling tool: ${call.name}`);
      
      const toolResult = await executeTool(call.name, call.args, user);
      
      // Append the function call and result to contents
      contents.push({
        role: 'model',
        parts: [{ functionCall: call }]
      });
      
      contents.push({
        role: 'user',
        parts: [{
          functionResponse: {
            id: call.id,
            name: call.name,
            response: toolResult
          }
        }]
      });

      // Call LLM again to synthesize the final response or decide next tool
      response = await aiClient.models.generateContent({
        model: 'llama-3.1-8b-instant',
        contents: contents,
        config: {
          systemInstruction: systemPrompt,
          temperature: 0.7,
          tools: [{ functionDeclarations: toolDefinitions }]
        }
      });
    }

    if (maxIterations === 0) {
      console.warn('⚠️ AI Router reached maximum function call iterations.');
    }

    const reply = response.text;

    // 6. Store in Memory
    await addMessageToMemory(user._id, sessionId, 'user', prompt);
    await addMessageToMemory(user._id, sessionId, 'assistant', reply);

    return reply;
  } catch (error) {
    console.error('Error processing AI request:', error);
    const detail = process.env.NODE_ENV === 'production'
      ? 'Unable to process your request right now'
      : (error.message || 'Unable to process your request');
    const errorMsg = `You have encountered an error: ${detail}. Please correct your details and try again.`;
    try {
      await addMessageToMemory(user._id, sessionId, 'assistant', errorMsg);
    } catch (_) {}
    return errorMsg;
  }
};

module.exports = {
  processAIRequest
};
