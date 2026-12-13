CREATE TABLE uczniowie (
  id INT PRIMARY KEY AUTO_INCREMENT,
  imie VARCHAR(50),
  wiek INT
);
INSERT INTO uczniowie (imie, wiek) VALUES ('Jan', 18), ('Ala', 17);
SELECT imie, wiek FROM uczniowie WHERE wiek > 17 ORDER BY imie;
SELECT imie FROM uczniowie;
UPDATE uczniowie SET wiek = 19 WHERE imie IS NULL;
INSERT INTO uczniowie (imie, wiek) VALUES ('Ola');
