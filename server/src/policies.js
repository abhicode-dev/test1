export const policies = [
  { id: 'POL001', title: 'Personal loan documents', text: 'Personal loan applications may require identity proof, address proof, income proof and recent bank statements. Exact requirements vary by lender and applicant profile.' },
  { id: 'POL002', title: 'Loan review and approval', text: 'A loan application is reviewed by an authorized human banking reviewer. The AI assistant must not approve, reject or promise a loan decision.' },
  { id: 'POL003', title: 'Credit limit', text: 'A credit limit is the maximum amount a customer may borrow or spend under a credit facility. Available credit may be lower than the credit limit when there is an outstanding balance.' },
  { id: 'POL004', title: 'Customer data privacy', text: 'Customer information must only be accessed for an authorized business purpose. Do not reveal another customer’s personal or financial information.' }
];
export function retrievePolicy(question) {
  const q = question.toLowerCase();
  const scored = policies.map(p => ({...p, score: p.text.toLowerCase().split(/\W+/).filter(w => w.length > 3 && q.includes(w)).length})).sort((a,b) => b.score-a.score);
  return scored.filter(p => p.score > 0).slice(0, 2);
}
