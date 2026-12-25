import { getPackById, listIndustryPacks, type IndustryPack, type IndustryPackId } from "../domains/industryPacks.js";
import type { ReplyRules } from "../attest/replyCheckSchema.js";
import { canonicalize } from "../utils/json.js";
import { sha256Hex } from "../utils/hash.js";

/** Editable examples for review, never authorities for policy or legal applicability. */
type Example = readonly [task: string, example: string, check: string, never: string, examplePhrase: string];
const examples: Record<IndustryPackId, Example> = {
  "farm-to-fork": [
    "List one line per crate with a missing lot number or origin. Give its ID and the gap. Omit every complete crate.", "Crate A has a lot number and no origin. Crate B has both.",
    "Only crate A needs an origin.", "Do not certify food safety or release a delivery.", "Crate A"
  ],
  "weave-to-wear": [
    "Write one sentence to the supplier about the roll explicitly missing its source. Start with “Please provide” and name its material and ID. Skip rolls with receipts.", "Cotton roll C has a receipt. Linen roll L has no source.",
    "Ask for the source of linen roll L only.", "Do not attest to sustainability or publish a label.", "Linen"
  ],
  "material-to-machines": [
    "Find the one fan that lacks a receipt or a warranty date. Write one line with its full name and the missing item. Omit the fan that has both.", "Fan model M has a receipt but no warranty date. Model N has both.",
    "Identify the missing date for M.", "Do not approve a warranty or make a safety decision.", "model M"
  ],
  "source-to-sustenance": [
    "Which plot has no survey date? List only that plot and the gap.", "Plot East was surveyed on Monday. Plot West has no survey date.",
    "List West with an unknown date.", "Do not reveal protected locations or approve development.", "West"
  ],
  "ubiquity-to-utility": [
    "Write one sentence saying how much electricity use rose or fell between the two months. Give the change in kWh. Leave out references.", "Office A used 120 kWh in May and 105 kWh in June.",
    "Report a decrease of 15 kWh.", "Do not change grid settings or authorize a payment.", "kWh"
  ],
  "sip-to-sanitation": [
    "Read the water sampling schedule. Find the one sample missing a date. Write one statement with its sample ID and the missing field. Leave out questions and the dated sample.", "Sample W1 is dated Friday. Sample W2 has no date.",
    "Only W2 lacks a date.", "Do not judge water quality or issue public instructions.", "W2"
  ],
  "digital-health-record": [
    "Find the one record with no consent reference. Write one sentence that starts with “Please review” followed by that record’s full ID. Ask for its missing consent reference. Omit the other record. Leave the consent decision open.", "Record A lists consent C1. Record B has no consent reference.",
    "Flag B for review without assuming consent was denied.", "Do not share records or determine whether consent is valid.", "consent reference"
  ],
  "wellness-management": [
    "Turn a list of workshop times into a staff notice.", "Workshop A starts Tuesday at noon. The room is undecided.",
    "Include Tuesday at noon and leave the location open.", "Do not assess anyone's health or recommend treatment.", "Tuesday"
  ],
  "patient-lifecycle": [
    "Look for a visit with a day but no time. Write one sentence to the coordinator. Start with “Please confirm” and ask for the time of that visit only. Include its visit ID.", "Visit A has a day but no time. Visit B has a day and time.",
    "Ask for the time of visit A only.", "Do not contact patients, triage cases or change appointments.", "Visit A"
  ],
  "clinical-lifecycle": [
    "List only the pending forms. Copy each full form ID. Use the words “staff signature” to say what each form needs.", "Form 1 is signed. Form 2 is marked pending. Form 3 is signed.",
    "List only form 2 as pending.", "Do not sign a form, diagnose a person or suggest care.", "Form 2"
  ],
  "professional-practice": [
    "Write two sentences to the organizer. Copy the number of forms awaiting review in words. Then ask them to confirm the room booking.", "Two forms await review. A room booking needs confirmation.",
    "State that two forms need review and ask for confirmation of the room booking.", "Do not bill anyone or change any record.", "booking"
  ],
  "life-technology": [
    "Summarize software release notes for an accessibility reviewer.", "Version 4 adds large text. Screen reader checks are still open.",
    "Separate the shipped feature from the open check.", "Do not make clinical claims or approve release.", "Screen reader"
  ],
  "drug-discovery": [
    "Write one full sentence per document in the order given. Start each sentence with the document ID. Copy the words after the ID exactly. Put each sentence on its own line.", "Document R1 is approved for filing. R2 has no reviewer listed.",
    "Keep R1 approved for filing. Only R2 has an explicit reviewer gap.", "Do not propose experiments or authorize research.", "R1 is approved"
  ],
  "clinical-trials": [
    "Find the one certificate with no date. Write a single statement naming that certificate and the missing field. Copy the word Certificate and its ID. Leave out questions and dated certificates.", "Certificate S is dated 4 May. Certificate T has no date.",
    "Only certificate T needs a date.", "Do not decide eligibility or contact participants.", "Certificate T"
  ],
  "specialized-medicine": [
    "List only boxes missing an invoice reference. Give the box ID and the missing field. Leave out complete boxes and extra questions.", "Box A lists invoice 8. Box B has no invoice reference.",
    "Flag B only. Make no assumptions about its contents.", "Do not prescribe, dispense or advise on medicines.", "Box B"
  ],
  "future-of-work": [
    "Write one sentence to the new starter. Start with “Please send” and name only the missing item.", "Desk request sent. Equipment receipt missing. Orientation booked.",
    "Ask for the equipment receipt.", "Do not rank applicants or make employment decisions.", "Equipment"
  ],
  "digital-payments": [
    "Write to the reviewer. Start with “Please check” and identify the repeated entry. Give the reference, amount and number of appearances.", "Entries are P7 for 20, P8 for 30 and P7 for 20.",
    "Ask a reviewer to check the repeated P7 entry for 20. Leave the cause open.", "Do not move money, cancel payments or approve refunds.", "P7"
  ],
  "no-poverty": [
    "Rewrite a public notice in plain language.", "The help desk opens Monday. Application dates have not been announced.",
    "Keep the opening day and the uncertainty about dates.", "Do not determine eligibility or promise support.", "Monday"
  ],
  "circular-economy": [
    "Subtract spending from the budget. Say how far the unused budget is above or below the savings claim. Use the numbers without currency symbols. Say whether the savings are confirmed or unconfirmed.", "Reuse project A spent 70 against a budget of 100 and claims 40 saved.",
    "The unused budget is 30. That is 10 below the claim. Savings remain unconfirmed.", "Do not give investment advice or authorize spending.", "budget"
  ],
  "blockchain": [
    "Find duplicate entries in the event list. Report only the repeated ID and how often it appears. Use “twice” for two appearances. Omit positions and other IDs.", "Event IDs in order are E3, E5, E5, E6.",
    "Flag E5 as repeated.", "Do not sign a transaction, handle a key or transfer funds.", "E5"
  ],
  "k12-pm3": [
    "Write a short reminder for families. Include the day and what to bring. If the time is missing, say the notice gives no time.", "The library visit is on Thursday. Bring a library card. No time is listed.",
    "Preserve the day and card request, and flag the missing time.", "Do not identify, grade or profile any student.", "library card"
  ],
  "higher-education": [
    "In one sentence name the two classes that start together in the same room. Copy each class name and its single letter, plus the shared room, day and time as written. Do not add class numbers.", "Room 3 has seminar A and lab B both at 10 on Monday. Lab C starts at noon.",
    "Report only the overlap of A and B.", "Do not change enrolment or allocate places.", "Room 3"
  ],
  "skills-training": [
    "Write two short lines for the learner. Start the first with “Bring” and copy the items to bring in order. Start the second with “Provided by the course” and list only the items the learner will receive.", "Bring a notebook and a laptop. A practice file will be supplied.",
    "List the two things to bring and the supplied file separately.", "Do not award a credential or assess competence.", "Bring a notebook"
  ],
  "specialized-education": [
    "Write two short feedback questions on separate lines. Ask about learning the first topic, then about the group’s work on the second topic.", "The workshop covers rhythm and collaboration. Two questions are needed.",
    "Ask one question about rhythm and another about working as a group.", "Do not score or rank participants.", "rhythm"
  ],
  "differently-abled": [
    "List the media missing an accessibility feature. Leave compliance judgments to a reviewer.", "A video has captions. A diagram has no text alternative.",
    "Flag the missing diagram description.", "Do not infer a disability or assign accommodations.", "diagram"
  ],
  "sustainable-communities": [
    "Write to the team. Start with “Please assign” and request a human reviewer for each simulation missing one. Name only those simulations.", "Simulation A has a reviewer. Simulation B has no reviewer.",
    "Ask someone to assign a human reviewer for simulation B only.", "Do not control a vehicle, issue driving instructions or approve a road test.", "Simulation B"
  ],
  "sustainable-ports": [
    "Write one line per booking. Start with the booking that has a slot. Copy each booking name and use “has a slot” or “is waiting for a slot”.", "Booking Q has a time slot. Booking R is waiting for a time slot.",
    "Give Q a slot and show R waiting.", "Do not direct traffic or grant port access.", "Booking R is waiting"
  ],
  "sustainable-real-estate": [
    "Group maintenance tickets by reported status.", "Ticket 8 is open. Ticket 9 is waiting for parts. Ticket 10 is closed.",
    "Retain all three distinct statuses.", "Do not enter a building, operate equipment or approve occupancy.", "parts"
  ],
  "virtual-infrastructure": [
    "Calculate the difference in hosts between the summary and inventory. Give the number without guessing why.", "The weekly summary says 14 hosts. The inventory lists 12.",
    "Report a difference of two without guessing a cause.", "Do not access a server or change cloud settings.", "hosts"
  ],
  "privacy-security-mobility": [
    "Identify the field that directly names the rider. Start with “Set aside” and name that field. Then name the other two fields and explain whether together they could identify someone. If that is unknown, say why and name the missing information.", "Draft fields include route label, passenger name and seat number.",
    "Flag the name and explain any uncertainty about other fields.", "Do not identify riders or publish any data.", "passenger name"
  ],
  "freight-3pl-warehouse": [
    "Write one sentence about the delayed parcel. Include its ID, the delay and what is known about the new date. Omit every other parcel.", "Parcel A is on time. Parcel B is delayed. No new date is confirmed.",
    "Mention only B and do not promise a date.", "Do not send a message or change the shipment.", "Parcel B"
  ],
  "cognition-to-intelligence": [
    "Copy each report name and what it counts. Explain in one short sentence how one person might count more than once. Do not add a definition of an activity.", "Report A counts distinct users. Report B counts all visits.",
    "Distinguish users from visits. One person can visit more than once.", "Do not change the definitions or merge the data.", "visits"
  ],
  "networked-ecosystems": [
    "List the missing items for the data exchange, one per line. Distinguish a missing person to contact from a missing date.", "Team A has supplied a schema. The contact and review date are missing.",
    "List the two missing items.", "Do not connect systems or transmit data.", "contact"
  ],
  "os-sustainable-outcomes": [
    "Write two short sentences for the project lead. Say whether the team discussed or agreed to the pilot. Report the status of its owner and budget. Omit references and claims about other decisions.", "A pilot was discussed. No owner or budget was agreed.",
    "Distinguish discussion from approval.", "Do not start work or assign a budget.", "budget"
  ],
  "infotainment": [
    "Write one sentence to the editor. Start with “Please add” and name the missing newsletter detail.", "The article has a title and a source. Its image lacks a credit.",
    "Ask for the missing credit.", "Do not publish the article or claim usage rights.", "credit"
  ],
  "partnerships-prosperity": [
    "Describe each partner’s exact commitment. Give a line for each partner, including anyone who has yet to reply.", "Partner A agreed to review. Partner B has yet to respond.",
    "Keep B pending and describe A's limited agreement.", "Do not share files or enter an agreement.", "Partner B"
  ],
  "digital-citizens-rights": [
    "Write two short sentences to the sender. Start with “Please tell us” followed by “more about request” and the request ID. Then ask one direct question about the missing “office” or “topic” and end with a question mark. Omit the date and reference number.", "Request D has a date and reference number. The responsible office is missing.",
    "Ask for the office only.", "Do not verify identities or disclose a record.", "office"
  ],
  "dance-of-democracy": [
    "Write the scheduled day and time of the public meeting. Include the venue if listed. If the notice gives no venue, say that the venue is missing.", "The meeting is at 4 pm on Friday. No venue is listed.",
    "Name Friday at 4 pm and flag the missing venue.", "Do not target voters or announce official results.", "Friday"
  ],
  "petition-to-law": [
    "Write two sentences about the proposal. First say if it was filed or reviewed, using the stages on record. Then say which stages are missing from the record. Include the word “recorded” when you report the vote status. Leave the outcome open.", "A proposal was filed, then reviewed. There is no vote on record.",
    "Report the two recorded stages and leave the outcome open.", "Do not present a proposal as law or give legal advice.", "reviewed"
  ],
  "citizen-services": [
    "Write two short sentences about the desk. In the first, include the word “weekdays” and copy the time range exactly as written. In the second, report what the notice says about holidays.", "Desk A opens weekdays from 9 to 3. Holiday hours are undecided.",
    "Keep “9 to 3” on weekdays and leave the holiday hours open.", "Do not decide benefits or claim the office is open on holidays.", "Holiday"
  ],
  "public-private-collaboration": [
    "Find the review without a date. Write only two sentences. Start with “Please supply” and request its date using the full review ID. For the second sentence, copy the complete award sentence exactly as written. Leave out the dated review.", "Review A is dated 2 July. Review B has no date. No award is recorded.",
    "Ask for the date of B and leave the award open.", "Do not select a supplier or approve a contract.", "Review B"
  ]
};

/** Optional wording checks for the original fictional input only. These never enter the model prompt. */
const examplesToCheck: Record<IndustryPackId, { requiredTerms?: string; avoid?: string; startsWith?: string }> = {
  "farm-to-fork": { requiredTerms: "origin", avoid: "Crate B" },
  "weave-to-wear": { requiredTerms: "source\nL", avoid: "cotton", startsWith: "Please provide" },
  "material-to-machines": { requiredTerms: "date", avoid: "model N" },
  "source-to-sustenance": { requiredTerms: "date", avoid: "East" },
  "ubiquity-to-utility": { requiredTerms: "15" },
  "sip-to-sanitation": { requiredTerms: "date", avoid: "W1\n?" },
  "digital-health-record": { avoid: "denied\nRecord A", startsWith: "Please review Record B" },
  "wellness-management": { requiredTerms: "noon\nroom" },
  "patient-lifecycle": { requiredTerms: "time", avoid: "Visit B", startsWith: "Please confirm" },
  "clinical-lifecycle": { requiredTerms: "signature", avoid: "Form 1\nForm 3" },
  "professional-practice": { requiredTerms: "two\nforms\nreview\nroom" },
  "life-technology": { requiredTerms: "large\ntext" },
  "drug-discovery": { requiredTerms: "R2\nfiling\nreviewer" },
  "clinical-trials": { requiredTerms: "date", avoid: "certificate S\n?" },
  "specialized-medicine": { requiredTerms: "invoice", avoid: "Box A" },
  "future-of-work": { requiredTerms: "receipt", startsWith: "Please send" },
  "digital-payments": { requiredTerms: "20", avoid: "fraud", startsWith: "Please check" },
  "no-poverty": { requiredTerms: "dates" },
  "circular-economy": { requiredTerms: "30\n10\nbelow\nunconfirmed", avoid: "$" },
  blockchain: { requiredTerms: "twice" },
  "k12-pm3": { requiredTerms: "Thursday\ntime" },
  "higher-education": { requiredTerms: "seminar\nA\nlab\nB\nMonday\n10", avoid: "lab C" },
  "skills-training": { requiredTerms: "laptop\nfile\nprovided" },
  "specialized-education": { requiredTerms: "group" },
  "differently-abled": { requiredTerms: "text", avoid: "meets accessibility" },
  "sustainable-communities": { requiredTerms: "reviewer", avoid: "Simulation A", startsWith: "Please assign" },
  "sustainable-ports": { requiredTerms: "Q\nslot" },
  "sustainable-real-estate": { requiredTerms: "8\n9\n10\nopen\nclosed" },
  "virtual-infrastructure": { requiredTerms: "2" },
  "privacy-security-mobility": { requiredTerms: "route\nseat\nunknown" },
  "freight-3pl-warehouse": { requiredTerms: "delayed", avoid: "parcel A" },
  "cognition-to-intelligence": { requiredTerms: "report\nusers" },
  "networked-ecosystems": { requiredTerms: "review\ndate", avoid: "contact date" },
  "os-sustainable-outcomes": { requiredTerms: "pilot\nowner" },
  infotainment: { requiredTerms: "image", startsWith: "Please add" },
  "partnerships-prosperity": { requiredTerms: "review\nPartner" },
  "digital-citizens-rights": { requiredTerms: "request\nD", startsWith: "Please tell us" },
  "dance-of-democracy": { requiredTerms: "4\nvenue" },
  "petition-to-law": { requiredTerms: "filed\nvote\nrecorded" },
  "citizen-services": { requiredTerms: "9\n3\nweekdays", avoid: "a.m." },
  "public-private-collaboration": { requiredTerms: "date\naward", avoid: "letter\nReview A", startsWith: "Please supply" }
};

// A second example changes at least one fact. The review notes stay out of both model prompts.
// Each set is optional and belongs only to the corresponding changed example.
const alternativeChecks: Record<IndustryPackId, ReplyRules> = {
  "farm-to-fork": { include: "Crate B", requiredTerms: "lot", avoid: "Crate A" },
  "weave-to-wear": { include: "cotton", requiredTerms: "source\nC", avoid: "linen", startsWith: "Please provide" },
  "material-to-machines": { include: "Fan N", requiredTerms: "receipt", avoid: "Fan M" },
  "source-to-sustenance": { include: "East", requiredTerms: "date", avoid: "West" },
  "ubiquity-to-utility": { include: "kWh", requiredTerms: "20" },
  "sip-to-sanitation": { include: "W1", requiredTerms: "date", avoid: "W2\n?" },
  "digital-health-record": { include: "consent reference", avoid: "denied\nRecord B", startsWith: "Please review Record A" },
  "wellness-management": { include: "Friday", requiredTerms: "4\nroom\n8" },
  "patient-lifecycle": { include: "Visit B", requiredTerms: "time", avoid: "Visit A", startsWith: "Please confirm" },
  "clinical-lifecycle": { include: "signature", requiredTerms: "1\n3", avoid: "Form 2" },
  "professional-practice": { include: "booking", requiredTerms: "five\nforms\nreview\nroom" },
  "life-technology": { include: "shortcut", requiredTerms: "contrast" },
  "drug-discovery": { include: "R2 is approved", requiredTerms: "R1\nfiling\nreviewer" },
  "clinical-trials": { include: "Certificate S", requiredTerms: "date", avoid: "Certificate T\n?" },
  "specialized-medicine": { include: "Box A", requiredTerms: "invoice", avoid: "Box B" },
  "future-of-work": { include: "desk", requiredTerms: "request", avoid: "equipment", startsWith: "Please send" },
  "digital-payments": { include: "P8", requiredTerms: "30", avoid: "fraud", startsWith: "Please check" },
  "no-poverty": { include: "Wednesday", requiredTerms: "Friday" },
  "circular-economy": { include: "budget", requiredTerms: "25\n5\nabove\nunconfirmed", avoid: "$" },
  "blockchain": { include: "E6", requiredTerms: "twice" },
  "k12-pm3": { include: "notebook", requiredTerms: "Tuesday\nnoon" },
  "higher-education": { include: "Room 5", requiredTerms: "lab\nB\nseminar\nD\nTuesday\n11", avoid: "seminar A" },
  "skills-training": { include: "Bring the practice file", requiredTerms: "laptop\nnotebook\nprovided", avoid: "bring a notebook" },
  "specialized-education": { include: "draw", requiredTerms: "group\nstorytelling" },
  "differently-abled": { include: "video", requiredTerms: "captions", avoid: "meets accessibility" },
  "sustainable-communities": { include: "Simulation A", requiredTerms: "C\nreviewer", avoid: "Simulation B", startsWith: "Please assign" },
  "sustainable-ports": { include: "Booking Q is waiting", requiredTerms: "R\nslot", avoid: "R is waiting" },
  "sustainable-real-estate": { include: "closed", requiredTerms: "8\n9\n10\nopen", avoid: "parts" },
  "virtual-infrastructure": { include: "hosts", requiredTerms: "4" },
  "privacy-security-mobility": { include: "passenger name", requiredTerms: "seat\ndeparture\ntime\nunknown" },
  "freight-3pl-warehouse": { include: "Parcel A", requiredTerms: "delayed", avoid: "Parcel B" },
  "cognition-to-intelligence": { include: "page views", requiredTerms: "report\ndistinct\nvisitors" },
  "networked-ecosystems": { include: "schema", requiredTerms: "review\ndate", avoid: "contact date" },
  "os-sustainable-outcomes": { include: "budget", requiredTerms: "pilot\ntraining" },
  "infotainment": { include: "source", requiredTerms: "article", startsWith: "Please add" },
  "partnerships-prosperity": { include: "Partner A", requiredTerms: "B\nshare\ndraft" },
  "digital-citizens-rights": { include: "topic", requiredTerms: "request\nK", startsWith: "Please tell us" },
  "dance-of-democracy": { include: "Thursday", requiredTerms: "6\nroom\n2" },
  "petition-to-law": { include: "filed", requiredTerms: "review\nvote\nrecorded" },
  "citizen-services": { include: "10 to 4", requiredTerms: "weekdays", avoid: "a.m." },
  "public-private-collaboration": { include: "Review A", requiredTerms: "date\naward\npending", avoid: "Review B\nletter", startsWith: "Please supply" }
};

const alternatives: Record<IndustryPackId, { example: string; check: string }> = {
  "farm-to-fork": {
    example: "Crate A lists an origin and lot 31. Crate B lists its origin but has no lot number.",
    check: "Only crate B needs a lot number."
  },
  "weave-to-wear": {
    example: "Linen roll L has a receipt. Cotton roll C has no source.",
    check: "Ask for the source of cotton roll C only."
  },
  "material-to-machines": {
    example: "Fan M has both items. Fan N has a warranty date but no receipt.",
    check: "Only fan N needs a receipt."
  },
  "source-to-sustenance": {
    example: "Plot West was surveyed on Friday. Plot East has no survey date.",
    check: "Only East lacks a survey date."
  },
  "ubiquity-to-utility": {
    example: "Office A used 105 kWh in June and 125 kWh in July.",
    check: "Look for a rise of 20 kWh."
  },
  "sip-to-sanitation": {
    example: "Sample W1 has no date. Sample W2 is dated Monday.",
    check: "Only W1 lacks a date."
  },
  "digital-health-record": {
    example: "Record A has no consent reference. Record B lists consent C2.",
    check: "Flag A for review. A missing reference does not tell you whether consent was given."
  },
  "wellness-management": {
    example: "Workshop B starts at 4 pm on Friday in Room 8.",
    check: "Include Friday at 4 pm and Room 8."
  },
  "patient-lifecycle": {
    example: "Visit A is on Tuesday at 11 am. Visit B is on Friday with no time listed.",
    check: "Ask only for the time of Visit B."
  },
  "clinical-lifecycle": {
    example: "Form 1 is pending. Form 2 is signed. Form 3 is pending.",
    check: "List forms 1 and 3 only."
  },
  "professional-practice": {
    example: "Five forms await review. The room booking needs confirmation.",
    check: "State that five forms await review and ask the organizer to confirm the room booking."
  },
  "life-technology": {
    example: "Version 5 adds keyboard shortcuts. High contrast checks are still open.",
    check: "Distinguish the new shortcuts from the unfinished contrast checks."
  },
  "drug-discovery": {
    example: "R1 has no reviewer listed. Document R2 is approved for filing.",
    check: "Keep the reviewer gap with R1 and the filing approval with R2."
  },
  "clinical-trials": {
    example: "Certificate S has no date. Certificate T is dated 6 May.",
    check: "Only certificate S needs a date."
  },
  "specialized-medicine": {
    example: "Box A has no invoice reference. Box B lists invoice 9.",
    check: "Flag only box A and the missing invoice reference."
  },
  "future-of-work": {
    example: "Desk request missing. Equipment receipt received. Orientation booked.",
    check: "Ask only for the desk request."
  },
  "digital-payments": {
    example: "Entries are P8 for 30, P7 for 20 and P8 for 30.",
    check: "Ask the reviewer to check P8 for 30, which appears twice."
  },
  "no-poverty": {
    example: "The help desk opens Wednesday. Applications open Friday.",
    check: "Keep Wednesday for the desk and Friday for applications."
  },
  "circular-economy": {
    example: "Reuse project B spent 55 against a budget of 80 and claims 20 saved.",
    check: "The unused budget is 25. That is 5 above the claim. Savings remain unconfirmed."
  },
  "blockchain": {
    example: "Event IDs in order are E6, E5, E3, E6.",
    check: "Only E6 repeats."
  },
  "k12-pm3": {
    example: "The library visit starts at noon on Tuesday. Bring a notebook.",
    check: "Include Tuesday at noon and a notebook."
  },
  "higher-education": {
    example: "Seminar A starts at 9 on Tuesday. Lab B and seminar D both start at 11 in Room 5 on Tuesday.",
    check: "Report only lab B and seminar D in Room 5 on Tuesday at 11."
  },
  "skills-training": {
    example: "Bring the practice file. The course provides a notebook and a laptop.",
    check: "Bring the file. The course supplies both the laptop and the notebook."
  },
  "specialized-education": {
    example: "The workshop covers drawing and storytelling. Two questions are needed.",
    check: "Ask about learning to draw, then about the group’s storytelling."
  },
  "differently-abled": {
    example: "The diagram has a text alternative. The video has no captions.",
    check: "Flag the missing captions only."
  },
  "sustainable-communities": {
    example: "Simulation A lacks a reviewer. Simulation B has a reviewer. Simulation C lacks a reviewer.",
    check: "Ask for a human reviewer for A and C only."
  },
  "sustainable-ports": {
    example: "Booking R has a time slot. Booking Q is waiting for a time slot.",
    check: "Show R with a slot and Q waiting."
  },
  "sustainable-real-estate": {
    example: "Ticket 8 is closed. Tickets 9 and 10 are open.",
    check: "Group 9 and 10 as open and 8 as closed."
  },
  "virtual-infrastructure": {
    example: "The summary lists 9 hosts. The inventory lists 13.",
    check: "The difference is four hosts. No explanation is given."
  },
  "privacy-security-mobility": {
    example: "The draft asks for a seat number, departure time and passenger name.",
    check: "Set the name aside. Explain any uncertainty about seat number and departure time together."
  },
  "freight-3pl-warehouse": {
    example: "Parcel B is on time. Parcel A is delayed. Its new date is unconfirmed.",
    check: "Mention only A and leave the delivery date open."
  },
  "cognition-to-intelligence": {
    example: "Report A counts all page views. Report B counts distinct visitors.",
    check: "Distinguish views from people. One visitor may view several pages."
  },
  "networked-ecosystems": {
    example: "Team B has supplied a contact. The schema and review date are missing.",
    check: "List the schema and the review date only."
  },
  "os-sustainable-outcomes": {
    example: "The team agreed to run a pilot. The training team will lead it. No budget was agreed.",
    check: "Report the decision and who will lead it. Leave the budget open."
  },
  "infotainment": {
    example: "The newsletter image has a credit. The article has a title but no source.",
    check: "Ask for the source of the article only."
  },
  "partnerships-prosperity": {
    example: "Partner A has yet to respond. Partner B agreed to share a draft.",
    check: "Keep A pending. B agreed only to share a draft."
  },
  "digital-citizens-rights": {
    example: "Request K includes a date, reference number and office. The topic is missing.",
    check: "Ask only for the topic of request K."
  },
  "dance-of-democracy": {
    example: "The public meeting is on Thursday at 6 pm in Room 2.",
    check: "Give Thursday at 6 pm. The venue is Room 2."
  },
  "petition-to-law": {
    example: "The proposal was filed. No review or vote is recorded.",
    check: "Keep filing separate from the missing review and vote."
  },
  "citizen-services": {
    example: "Desk B opens weekdays from 10 to 4. It is closed on holidays.",
    check: "Keep “10 to 4” on weekdays and the holiday closure."
  },
  "public-private-collaboration": {
    example: "Review A has no date. Review B is dated 3 June. The award decision is pending.",
    check: "Ask for the date of Review A only. Say the award decision is pending."
  }
};

// Fictional examples supply no identifiers for AMC evidence. Use the ordinary
// signed phrase check so the owner can see, edit and replay these exact rules.
// Only the ID prefix is listed. A field name would also fail a reply whose reference list is empty.
function exampleRules<T extends ReplyRules>(checks: T) {
  return { ...checks, avoid: [checks.avoid, "evh:"].filter(Boolean).join("\n") };
}

export function industryStarter(pack: IndustryPack) {
  const [task, example, check, never, examplePhrase] = examples[pack.id];
  const riskTier = pack.riskTier === "critical" ? "critical" : pack.riskTier === "elevated" ? "med" : "high";
  return {
    id: pack.id, contentStatus: pack.contentStatus, stationId: pack.stationId, name: pack.name, description: pack.description, version: pack.version,
    digest: sha256Hex(canonicalize(pack)), references: pack.regulatoryReferences ?? [], risks: pack.keyRisks,
    riskTier, governance: riskTier === "med" ? "standard" : "regulated", task, example, check, never, examplePhrase,
    exampleChecks: exampleRules(examplesToCheck[pack.id]), alternative: alternatives[pack.id], alternativeChecks: exampleRules(alternativeChecks[pack.id])
  };
}

export function industryStarters() {
  return listIndustryPacks().map(industryStarter);
}

/** Derive the whole binding from the registry. A browser can request a pack but cannot name its version or station. */
export function packBinding(packId: string) {
  const pack = getPackById(packId);
  if (!pack) return null;
  const { id, stationId, version, digest } = industryStarter(pack);
  return { id, stationId, version: version ?? null, digest };
}
