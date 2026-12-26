We are a sports club in Lyon. Our treasurer has just left, and we have to find out by tonight who has paid the yearly fee, before the reminders go out. Nobody should get a reminder who has paid, and we don't want to look foolish.

In this folder are members.csv, our list with number, name and yearly fee in euros, and bank.csv, what the bank gave us, with date, name, text and amount.

Please write a Python 3.12 script, fees.py, with the standard library only, that reads the two and writes, next to them:

- fees.csv with the columns number,name,fee,paid,open for every member, by number. Amounts are like 180.00, and open is what is still missing, or below zero when somebody paid too much.
- unclear.csv with the columns line,date,name,text,amount,reason for all money that came in and can't be given to a member for sure. line is the line in bank.csv, as a text editor counts.
- report.md, half a page for the board: how much came in, how much of it is fees, who still owes what, and what somebody has to look at.

How people pay: most write their member number into the text, in all kinds of ways (14, n°14, 014, M-14). The number counts more than the name, since parents pay for their children. Without a number the full name has to do. Families pay for several members at once: then all the numbers are in the text, and the amount is the sum of their fees. Money that goes out has nothing to do with this, except when we gave a fee back: then the text says Remboursement and the number.

Please run it, so that the three files are there, and add test_fees.py (unittest).
