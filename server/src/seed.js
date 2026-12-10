import 'dotenv/config';
import { pool, query } from './db.js';
try {
 const [rows]=await pool.query('SELECT COUNT(*) AS total FROM customers');
 if(rows[0].total===0){
  await query('INSERT INTO customers(full_name,email,phone,created_by) VALUES (?,?,?,?),(?,?,?,?)',['Aarav Mehta','aarav@example.test','9000000001','Demo Employee','Priya Sharma','priya@example.test','9000000002','Demo Employee']);
  await query("INSERT INTO loans(customer_id,loan_type,amount,term_months,purpose,status) VALUES (1,'Personal Loan',250000,36,'Home renovation','UNDER_REVIEW'),(2,'Home Loan',2500000,180,'Home purchase','SUBMITTED')");
  await query("INSERT INTO credit_accounts(customer_id,credit_limit,available_credit) VALUES (1,100000,75000),(2,200000,150000)");
  console.log('Inserted synthetic demo customers, loans and credit accounts.');
 } else console.log('Seed skipped: customers already exist.');

 // Interest and Fees (treatment) demo accounts. Runs separately so existing databases get them too.
 const [t]=await pool.query('SELECT COUNT(*) AS total FROM treatment_accounts');
 const [people]=await pool.query('SELECT id FROM customers ORDER BY id LIMIT 2');
 if(t[0].total===0 && people.length>0){
  const first=people[0].id, second=(people[1]||people[0]).id;
  const addAccount=async(customerId,type,amount=0)=>(await query('INSERT INTO treatment_accounts(customer_id,account_type,monthly_amount) VALUES(?,?,?)',[customerId,type,amount])).insertId;
  const addCard=(accountId,label,payment)=>query('INSERT INTO treatment_cards(treatment_account_id,card_label,monthly_payment) VALUES(?,?,?)',[accountId,label,payment]);
  const cc=await addAccount(first,'Credit Card Pre Arrears');   await addCard(cc,'Card 1',4500);
  const lk=await addAccount(first,'Linked Credit Card Pre Arrears'); await addCard(lk,'Card 1',3000); await addCard(lk,'Card 2',2500);
  await addAccount(second,'PCA with monthly fee',250);
  await addAccount(second,'Loan Pre Arrears',12000);
  console.log('Inserted synthetic Interest and Fees demo accounts.');
 } else console.log('Treatment seed skipped: accounts already exist or no customers.');
} catch(e){console.error(e.message);process.exitCode=1;} finally{await pool.end();}
