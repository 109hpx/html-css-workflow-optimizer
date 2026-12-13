CREATE TABLE oceny (
  id INT PRIMARY KEY AUTO_INCREMENT,
  przedmiot VARCHAR(40),
  ocena INT
);
INSERT INTO oceny (przedmiot, ocena) VALUES ('Fizyka', 5);
SELECT przedmiot, ocena FROM oceny WHERE ocena = 5;
SELECT przedmiot FROM oceny WHERE przedmiot = 'Fizyka';
SELECT przedmiot, COUNT(*) FROM oceny GROUP BY przedmiot ORDER BY przedmiot DESC;
SELECT * FROM oceny WHERE przedmiot LIKE 'Fiz%';
SET @prog = 4;
SELECT * FROM oceny WHERE ocena > @prog;
DELETE FROM oceny WHERE ocena IS NULL;
